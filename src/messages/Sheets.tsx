import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Archive, Bell, BellOff, Check, CircleDot, Copy, Forward, Hash, Link, Lock, MessageSquareText, Pencil, Pin, PinOff, Search, SmilePlus, Trash2 } from "lucide-react";
import { REACTIONS, type ReactionKey } from "../../shared/reactions";
import { MESSAGE_LIMITS, type BrowseChannel, type MembershipPatch, type MessageView } from "../../shared/messages";
import { settingsItems } from "./ChannelSettings";
import type { SettingsState } from "./settingsModel";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { whenHistorySettled } from "../historyDialogs";
import * as messagesApi from "./api";
import { failureText } from "./api";
import { isTouchDevice } from "./composerModel";
import { channelNameHint, tidyChannelName } from "./routeModel";
import { plainMentions } from "../ui/mentions/mentionTokensModel";
import { LAYER, SHEET_CLICK_GRACE_MS } from "./layers";

/**
 * The Messages sheets and dialogs (docs/plan/MESSAGES.md §5.6): Browse channels, Create channel, and the
 * phone's message action sheet (a conversation's details are in DetailsSheet.tsx, loaded when opened). Each is a history layer (useHistoryDialogGuard): Back closes it, not the page.
 * Every access-dependent control follows the channel's `you` (D1508), never the team role alone.
 */

// ---------------------------------------------------------------- create

// The layer names and the long-press grace live in layers.ts (MSG-E: these sheets load on first use; the names stay in the Messages chunk).
export { LAYER, SHEET_CLICK_GRACE_MS } from "./layers";

export function CreateChannelDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (input: { name: string; kind: "public" | "private"; topic?: string }) => Promise<void> }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.create}:new` });
  const [raw, setRaw] = useState("");
  const [kind, setKind] = useState<"public" | "private">("public");
  const [topic, setTopic] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const nameId = useId();
  const name = tidyChannelName(raw);
  const hint = channelNameHint(raw, { touched, serverError: nameError });
  const problem = channelNameHint(raw, { touched: true }).invalid;
  const submit = async () => {
    setTouched(true);
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try { await onCreate({ name, kind, ...(topic.trim() ? { topic: topic.trim() } : {}) }); } catch (reason) {
      // The name's own problem shows under the Name field, which is marked invalid (QA 1585: "That name is taken." sat at the bottom).
      if (messagesApi.errorCode(reason) === "NAME_TAKEN") { setNameError(failureText(reason, "That name is taken.")); document.getElementById(nameId)?.focus(); }
      else setError(failureText(reason, "Could not create the channel"));
      setBusy(false);
    }
  };
  return <ModalDialog title="Create a channel" eyebrow="Messages" onClose={onClose} busy={busy} className="msg-dialog">
    <form className="file-dialog-form msg-form" onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate>
      <label htmlFor={nameId}>Name</label>
      <div className="msg-name-field">
        <span aria-hidden="true">#</span>
        <input id={nameId} value={raw} maxLength={MESSAGE_LIMITS.channelName + 20} autoFocus autoComplete="off" spellCheck={false} placeholder="e.g. plan-budget"
          aria-invalid={hint.invalid ? true : undefined} aria-describedby={`${nameId}-hint`} onChange={(event) => { setRaw(event.target.value); setError(null); setNameError(null); }} onBlur={() => setTouched(Boolean(raw))} />
      </div>
      {/* One line, always the same height: a long preview or an error never moves the dialog. */}
      <p id={`${nameId}-hint`} className={`msg-name-hint ${hint.invalid ? "file-dialog-error" : "file-dialog-hint"}`} title={hint.text} role={nameError ? "alert" : undefined}>{hint.text}</p>
      <fieldset className="msg-kind">
        <legend>Who can see it</legend>
        <label className={kind === "public" ? "selected" : ""}><input type="radio" name="msg-kind" checked={kind === "public"} onChange={() => setKind("public")} /><Hash aria-hidden="true" /><span><strong>Public</strong><small>Anyone on the team can find and join it.</small></span></label>
        <label className={kind === "private" ? "selected" : ""}><input type="radio" name="msg-kind" checked={kind === "private"} onChange={() => setKind("private")} /><Lock aria-hidden="true" /><span><strong>Private</strong><small>Only people added to it can read it.</small></span></label>
      </fieldset>
      <label htmlFor={`${nameId}-topic`}>Topic <small>(optional)</small></label>
      <input id={`${nameId}-topic`} value={topic} maxLength={MESSAGE_LIMITS.topic} placeholder="What it is for" onChange={(event) => setTopic(event.target.value)} />
      {error && <p className="file-dialog-error" role="alert">{error}</p>}
      <footer className="file-dialog-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy}>{busy ? "Creating…" : "Create channel"}</button>
      </footer>
    </form>
  </ModalDialog>;
}

// ---------------------------------------------------------------- browse

export function BrowseSheet({ onClose, onOpen, onJoin, initialTab = "channels", version = 0 }: { onClose: () => void; onOpen: (channel: BrowseChannel) => void; onJoin: (channel: BrowseChannel) => Promise<void>; initialTab?: "channels" | "archived";
  /** Changes when one of your conversations is created or changed (a stream event): the list loads again (review C). */
  version?: number }) {
  // MSG-C (D1556): an "Archived" tab lists archived channels (public ones, and private ones you are in).
  const [tab, setTab] = useState<"channels" | "archived">(initialTab);
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.browse}:${tab === "archived" ? "archived" : "all"}` });
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ channels: BrowseChannel[]; nextCursor: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const searchId = useId();
  const archived = tab === "archived";
  const load = useCallback(async (q: string, cursor: string | null = null) => {
    try {
      const page = await messagesApi.browseChannels(q, cursor, archived);
      setResult((current) => cursor && current ? { channels: [...current.channels, ...page.channels], nextCursor: page.nextCursor } : page);
      setError(null);
    } catch (reason) { setError(failureText(reason, "Could not load the channels")); }
  }, [archived]);
  useEffect(() => {
    setResult(null);
    const timer = window.setTimeout(() => { void load(query.trim()); }, query ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);
  // A conversation of yours made public, renamed, archived: the open list follows (quietly, keeping what is shown meanwhile).
  const seenVersion = useRef(version);
  useEffect(() => {
    if (seenVersion.current === version) return;
    seenVersion.current = version;
    void load(query.trim());
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  return <ModalDialog title="Browse channels" eyebrow="Messages" onClose={onClose} variant="sheet" className="msg-dialog msg-browse">
    <div className="msg-tabs" role="tablist" aria-label="Which channels">
      <button type="button" role="tab" aria-selected={!archived} className={!archived ? "active" : ""} onClick={() => setTab("channels")}><Hash aria-hidden="true" />Channels</button>
      <button type="button" role="tab" aria-selected={archived} className={archived ? "active" : ""} onClick={() => setTab("archived")}><Archive aria-hidden="true" />Archived</button>
    </div>
    <div className="msg-sheet-search">
      <Search aria-hidden="true" />
      <input id={searchId} type="search" value={query} placeholder={archived ? "Search archived channels" : "Search public channels"} aria-label={archived ? "Search archived channels" : "Search public channels"} autoFocus onChange={(event) => setQuery(event.target.value)} />
    </div>
    <div className="file-dialog-body msg-sheet-body">
      {joinError && <p className="file-dialog-error" role="alert">{joinError}</p>}
      {error ? <p className="file-dialog-error" role="alert">{error}</p>
        : !result ? <p className="msg-muted" role="status">Loading…</p>
          : !result.channels.length ? <p className="msg-muted" role="status">{archived ? (query ? "No archived channel matches." : "No archived channels.") : query ? "No public channel matches." : "No public channels yet."}</p>
            : <ul className="msg-browse-list">
              {result.channels.map((channel) => <li key={channel.id} className="msg-browse-row">
                <button type="button" className="msg-browse-open" onClick={() => onOpen(channel)}>
                  <span className="msg-browse-name">{channel.kind === "private" ? <Lock aria-hidden="true" /> : <Hash aria-hidden="true" />}<span>{channel.name}</span></span>
                  <span className="msg-browse-meta">{archived ? "Archived · " : channel.joined ? "Joined · " : ""}{channel.memberCount} {channel.memberCount === 1 ? "member" : "members"}{channel.topic ? ` · ${channel.topic}` : ""}</span>
                </button>
                {!channel.joined && !archived && <button type="button" className="msg-button" disabled={joining === channel.id} onClick={() => {
                  setJoining(channel.id);
                  setJoinError(null);
                  void onJoin(channel).catch((reason) => setJoinError(failureText(reason, `Could not join #${channel.name}`))).finally(() => setJoining(null));
                }}>{joining === channel.id ? "Joining…" : "Join"}</button>}
              </li>)}
            </ul>}
      {result?.nextCursor && <button type="button" className="msg-button msg-more" onClick={() => { void load(query.trim(), result.nextCursor); }}>Show more</button>}
    </div>
  </ModalDialog>;
}


// ---------------------------------------------------------------- the phone's action sheet


type ActionSheetProps = {
  message: MessageView;
  me: string;
  canPost: boolean;
  canManage: boolean;
  inThread: boolean;
  /** Opened by a long press (the finger is still down): clicks in its first moment are ignored. */
  viaLongPress?: boolean;
  onClose: () => void;
  onReact: (emoji: ReactionKey) => void;
  onReply: () => void;
  onEdit: () => void;
  onCopyLink: () => void;
  onCopyText: () => void;
  onMarkUnread: () => void;
  onDelete: () => void;
  /** MSG-B: follow or unfollow the message's thread (a top-level message; absent elsewhere). */
  onFollow?: (on: boolean) => void;
  /** MSG-B: the full emoji picker for a reaction (D1542). */
  onMoreReactions?: () => void;
  /** MSG-C: pin or unpin (when you may), forward, and Mark unread for members (archived channels too). */
  onPin?: (on: boolean) => void;
  onForward?: () => void;
  canMarkUnread?: boolean;
};

export function ActionSheet({ message, me, canPost, canManage, inThread, viaLongPress = false, onClose, onReact, onReply, onEdit, onCopyLink, onCopyText, onMarkUnread, onDelete, onFollow, onMoreReactions, onPin, onForward, canMarkUnread = canPost }: ActionSheetProps) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.action}:${message.id}${inThread ? ".t" : ""}` });
  const own = message.author?.id === me && message.kind === "user";
  // MSG-E fixes (B1): an agent's row still "Thinking…" (or failed) is not forwarded, pinned or linked.
  const unfinished = Boolean(message.agent && message.agent.state !== "done");
  // B5: a finger lifting after a long press must not close the sheet or pick an action in its first moment.
  const [openedAt] = useState(() => performance.now());
  const settled = () => !viaLongPress || performance.now() - openedAt >= SHEET_CLICK_GRACE_MS;
  const close = () => { if (settled()) onClose(); };
  // The sheet's history layer goes first (its sentinel), then the action (a thread route, a confirm).
  const run = (action: () => void) => () => { if (!settled()) return; onClose(); window.setTimeout(() => { whenHistorySettled(action); }, 0); };
  // Opened by touch: focus the sheet itself, not its × (a heavy ring on × after a long press).
  const markerRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (isTouchDevice()) markerRef.current?.closest<HTMLElement>(".msg-action-sheet")?.focus({ preventScroll: true }); }, []);
  return <ModalDialog title={message.author?.name ?? "Message"} eyebrow="Message" onClose={close} className="msg-dialog msg-action-sheet">
    {/* Which message it acts on: one line of it. */}
    <p ref={markerRef} className="msg-sheet-preview">{message.deleted ? "Deleted message" : (message.text || plainMentions(message.markdown, message.mentions)).replace(/\s+/gu, " ").trim() || "Message"}</p>
    {canPost && <div className="msg-quick-reactions" role="group" aria-label="React">
      {REACTIONS.slice(0, 6).map((reaction) => <button key={reaction.key} type="button" className={message.reactions.some((item) => item.emoji === reaction.key && item.reacted) ? "pressed" : ""}
        aria-label={reaction.label} aria-pressed={message.reactions.some((item) => item.emoji === reaction.key && item.reacted)} onClick={run(() => onReact(reaction.key))}><span aria-hidden="true">{reaction.glyph}</span></button>)}
      {onMoreReactions && <button type="button" className="msg-quick-more" aria-label="More emoji" title="More emoji" onClick={run(onMoreReactions)}><SmilePlus aria-hidden="true" /></button>}
    </div>}
    <ul className="msg-action-list">
      {canPost && !inThread && <li><button type="button" onClick={run(onReply)}><MessageSquareText aria-hidden="true" />Reply in thread</button></li>}
      {onFollow && !inThread && message.following !== null && message.following !== undefined && <li><button type="button" onClick={run(() => onFollow(!message.following))}>{message.following ? <BellOff aria-hidden="true" /> : <Bell aria-hidden="true" />}{message.following ? "Unfollow thread" : "Follow thread"}</button></li>}
      {own && canPost && !message.blocks && <li><button type="button" onClick={run(onEdit)}><Pencil aria-hidden="true" />Edit message</button></li>}
      {onForward && !unfinished && <li><button type="button" onClick={run(onForward)}><Forward aria-hidden="true" />Forward message…</button></li>}
      {onPin && (message.pinned || !unfinished) && <li><button type="button" onClick={run(() => onPin(!message.pinned))}>{message.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}{message.pinned ? "Unpin from conversation" : "Pin to conversation"}</button></li>}
      {!unfinished && <li><button type="button" onClick={run(onCopyLink)}><Link aria-hidden="true" />Copy link</button></li>}
      <li><button type="button" onClick={run(onCopyText)}><Copy aria-hidden="true" />Copy text</button></li>
      {canMarkUnread && !inThread && <li><button type="button" onClick={run(onMarkUnread)}><CircleDot aria-hidden="true" />Mark unread</button></li>}
      {(((own || (message.author?.kind === "agent" && message.author.runBy?.id === me)) && canPost) || canManage) && <li><button type="button" className="danger" onClick={run(onDelete)}><Trash2 aria-hidden="true" />Delete message…</button></li>}
    </ul>
  </ModalDialog>;
}

/** The external-link sheet (Chat's, T304): the full address before it is followed. MSG-F: loaded with the sheets (the chunk budget). */
export function ExternalLinkSheet({ href, onClose, onCopy }: { href: string; onClose: () => void; onCopy: (href: string) => void }) {
  useHistoryDialogGuard(true, onClose);
  // D1604: focus starts on Open (the dialog's own effect, which runs first, would leave it on the icon-only ×): Enter opens, Escape cancels.
  const openRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => { openRef.current?.focus({ preventScroll: true }); }, []);
  let host = href;
  try { host = new URL(href).host; } catch { /* shown as is */ }
  return <ModalDialog title="Open this link?" eyebrow={host} onClose={onClose} className="msg-dialog msg-link-sheet">
    <p className="msg-link-url"><code>{href}</code></p>
    <p className="file-dialog-hint msg-link-hint">This link was posted in a channel. Check the address before opening it.</p>
    <footer className="file-dialog-actions">
      <button type="button" className="secondary-button" onClick={() => onCopy(href)}>Copy link</button>
      <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
      <a className="primary-button msg-link-open" href={href} target="_blank" rel="noopener noreferrer" onClick={onClose} ref={openRef}>Open</a>
    </footer>
  </ModalDialog>;
}


/** The phone's sheet for a list row (a long press): the same choices as 52 px rows. */
export function RowSettingsSheet({ id, name, state, onChange, onClose }: { id: string; name: string; state: SettingsState; onChange: (patch: MembershipPatch) => Promise<unknown>; onClose: () => void }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.rowMenu}:${id}` });
  const [error, setError] = useState<string | null>(null);
  // As the message action sheet (B5): it opens under the finger of a long press, so the click of that finger
  // lifting (on Mute, say) in its first moment is not a choice, and does not close it either.
  const [openedAt] = useState(() => performance.now());
  const settled = () => performance.now() - openedAt >= SHEET_CLICK_GRACE_MS;
  const close = () => { if (settled()) onClose(); };
  const run = (patch: MembershipPatch) => { if (!settled()) return; setError(null); onChange(patch).then(onClose, (reason) => setError(failureText(reason, "Could not change it"))); };
  const items = settingsItems(state, run);
  return <ModalDialog title={name} eyebrow="Conversation" onClose={close} className="msg-dialog msg-action-sheet msg-settings-sheet">
    {error && <p className="file-dialog-error msg-sheet-error" role="alert">{error}</p>}
    <ul className="msg-action-list" role="menu" aria-label={`Settings for ${name}`}>
      {items.map((item) => item.separator ? <li key={item.id} role="separator" className={`msg-sheet-separator${item.label ? "" : " msg-sheet-rule"}`}>{item.label && <span>{item.label}</span>}</li>
        : <li key={item.id} role="none"><button type="button" role={item.radio ? "menuitemradio" : "menuitem"} aria-checked={item.radio ? Boolean(item.checked) : undefined} onClick={item.onSelect}>
          {item.radio ? <span className="msg-menu-check" aria-hidden="true">{item.checked && <Check />}</span> : item.icon ? <item.icon aria-hidden="true" /> : null}
          <span className="msg-menu-label">{item.label}</span>{item.hint && <span className="msg-menu-hint">{item.hint}</span>}
        </button></li>)}
    </ul>
  </ModalDialog>;
}
