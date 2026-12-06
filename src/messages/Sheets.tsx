import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Archive, ArchiveRestore, Bell, BellOff, CircleDot, Copy, Crown, Forward, Globe, Hash, Link, LogIn, LogOut, Lock, MessageSquareText, Pencil, Pin, PinOff, Search, SmilePlus, Trash2, UserPlus, X } from "lucide-react";
import { REACTIONS, type ReactionKey } from "../../shared/reactions";
import {
  channelNameProblem, MESSAGE_LIMITS, normalizeChannelName, type AddableUser, type BrowseChannel, type ChannelMemberView, type ChannelView, type MemberRole, type MessageView
} from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { whenHistorySettled } from "../historyDialogs";
import { Avatar } from "../ui/Avatar";
import { Select } from "../ui/Select";
import * as messagesApi from "./api";
import { failureText } from "./api";
import { isTouchDevice } from "./composerModel";
import { channelNameHint, tidyChannelName } from "./routeModel";
import { plainMentions } from "./messageMentionsModel";

/**
 * The Messages sheets and dialogs (docs/plan/MESSAGES.md §5.6): Browse channels, Create channel, the
 * channel's details (about, members with roles, add people, leave or join), and the phone's message
 * action sheet. Each is a history layer (useHistoryDialogGuard): Back closes it, not the page.
 * Every access-dependent control follows the channel's `you` (D1508), never the team role alone.
 */

// ---------------------------------------------------------------- create

/** Each sheet names its history layer (H3) so Forward can open it again after Back closed it and the page moved on. */
export const LAYER = { create: "messages.create", browse: "messages.browse", details: "messages.details", action: "messages.action", emoji: "messages.emoji", forward: "messages.forward", convert: "messages.convert", rowMenu: "messages.rowmenu" } as const;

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

// ---------------------------------------------------------------- details

const ROLE_LABEL: Record<MemberRole, string> = { owner: "Owner", manager: "Manager", member: "Member" };
const ROLE_OPTIONS = (["owner", "manager", "member"] as const).map((role) => ({ value: role, label: ROLE_LABEL[role] }));

type DetailsProps = {
  /** A dialog opened from the sheet (a conversion) is on top: the sheet steps aside but keeps its history layer (Back returns to it). */
  hidden?: boolean;
  /** MSG-C (D1556, D1559): archive or unarchive, move to the Bin, make private or public (owners). */
  onArchive?: (on: boolean) => Promise<void>;
  onDelete?: () => void;
  onConvert?: (to: "public" | "private") => void;
  channel: ChannelView;
  me: string;
  onClose: () => void;
  onRename: (patch: { name?: string; topic?: string }) => Promise<void>;
  onLeave: () => Promise<void>;
  onJoin: () => Promise<void>;
  /** After you took ownership of a channel left without a live owner: your access is fetched again (D1543). */
  onClaimed?: () => Promise<unknown>;
  askConfirm: (request: { title: string; message: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;
};

export function DetailsSheet({ channel, me, onClose, onRename, onLeave, onJoin, onClaimed, askConfirm, onArchive, onDelete, onConvert, hidden = false }: DetailsProps) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.details}:${channel.id}` });
  const you = channel.you;
  const [members, setMembers] = useState<ChannelMemberView[] | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic);
  const [saving, setSaving] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const fieldId = useId();
  const normalized = normalizeChannelName(name);
  const nameProblem = channelNameProblem(normalized);
  const loadMembers = useCallback(async () => {
    try { setMembers((await messagesApi.loadMembers(channel.id)).members); setMembersError(null); } catch (reason) { setMembersError(failureText(reason, "Could not load the members")); }
  }, [channel.id]);
  useEffect(() => { void loadMembers(); }, [loadMembers, channel.memberCount]);
  useEffect(() => { setName(channel.name); setTopic(channel.topic); }, [channel.name, channel.topic]);

  const saveAbout = async () => {
    if (nameProblem || saving) return;
    const patch = { ...(normalized !== channel.name ? { name: normalized } : {}), ...(topic.trim() !== channel.topic ? { topic: topic.trim() } : {}) };
    if (!Object.keys(patch).length) return;
    setSaving(true);
    setAboutError(null);
    // No toast: the saved name and topic, and the Save button going away, are the confirmation.
    try { await onRename(patch); } catch (reason) { setAboutError(failureText(reason, "Could not save")); } finally { setSaving(false); }
  };
  // Errors stay in the sheet, next to what failed (a toast covered the composer, QA 1585).
  const [memberError, setMemberError] = useState<string | null>(null);
  const [footError, setFootError] = useState<string | null>(null);
  const changeRole = async (member: ChannelMemberView, role: MemberRole) => {
    setMemberError(null);
    try { await messagesApi.setMemberRole(channel.id, member.user.id, role); await loadMembers(); } catch (reason) { setMemberError(failureText(reason, `Could not change ${member.user.name}'s role`)); }
  };
  const remove = async (member: ChannelMemberView) => {
    if (!await askConfirm({ title: `Remove ${member.user.name}?`, message: `${member.user.name} will no longer read or post in #${channel.name}.`, confirmLabel: "Remove", danger: true })) return;
    setMemberError(null);
    try { await messagesApi.removeMember(channel.id, member.user.id); await loadMembers(); } catch (reason) { setMemberError(failureText(reason, `Could not remove ${member.user.name}`)); }
  };
  const leave = async () => {
    if (!await askConfirm({ title: `Leave #${channel.name}?`, message: channel.kind === "private" ? "You will need someone in it to add you again." : "You can join again from Browse channels.", confirmLabel: "Leave", danger: true })) return;
    setFootError(null);
    try { await onLeave(); } catch (reason) { setFootError(failureText(reason, "Could not leave")); }
  };
  const dirty = normalized !== channel.name || topic.trim() !== channel.topic;
  const archive = async () => {
    if (!onArchive) return;
    if (!await askConfirm({ title: `Archive #${channel.name}?`, message: "Nobody can post, react or change it while it is archived. It leaves everyone's channel list, and stays readable and searchable from Browse channels › Archived. You can unarchive it later.", confirmLabel: "Archive" })) return;
    setFootError(null);
    try { await onArchive(true); } catch (reason) { setFootError(failureText(reason, "Could not archive")); }
  };
  // D1524, D1543: a channel with no live owner; the server names the one person who may take it over.
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState<string | null>(null);
  const claim = async () => {
    setClaiming(true);
    setClaimError(null);
    try {
      await messagesApi.setMemberRole(channel.id, me, "owner");
      await onClaimed?.();
      await loadMembers();
    } catch (reason) { setClaimError(failureText(reason, "Could not make you the owner")); } finally { setClaiming(false); }
  };

  if (hidden) return null;
  return <ModalDialog title={`#${channel.name}`} eyebrow={channel.kind === "private" ? "Private channel" : "Public channel"} onClose={onClose} variant="sheet" className="msg-dialog msg-details">
    <div className="file-dialog-body msg-sheet-body">
      {you.canClaimOwnership && <div className="msg-claim" role="note">
        <p>This channel has no owner.{claimError && <span className="msg-inline-error" role="alert"> {claimError}</span>}</p>
        <button type="button" className="msg-button msg-button-primary" disabled={claiming} onClick={() => { void claim(); }}><Crown aria-hidden="true" />{claiming ? "Saving…" : "Become owner"}</button>
      </div>}
      <section className="msg-details-section" aria-labelledby={`${fieldId}-about`}>
        <h3 id={`${fieldId}-about`} className="msg-section-label">About</h3>
        {you.canManage ? <form className="file-dialog-form msg-form msg-about-form" onSubmit={(event) => { event.preventDefault(); void saveAbout(); }} noValidate>
          <label htmlFor={`${fieldId}-name`}>Name</label>
          <div className="msg-name-field"><span aria-hidden="true">#</span><input id={`${fieldId}-name`} value={name} maxLength={MESSAGE_LIMITS.channelName + 20} spellCheck={false}
            aria-invalid={nameProblem ? true : undefined} onChange={(event) => setName(event.target.value)} /></div>
          {nameProblem ? <p className="file-dialog-error">{nameProblem}</p> : normalized !== name ? <p className="file-dialog-hint">Will be #{normalized}</p> : null}
          <label htmlFor={`${fieldId}-topic`}>Topic</label>
          <input id={`${fieldId}-topic`} value={topic} maxLength={MESSAGE_LIMITS.topic} placeholder="What it is for" onChange={(event) => setTopic(event.target.value)} />
          {aboutError && <p className="file-dialog-error" role="alert">{aboutError}</p>}
          {dirty && <div className="msg-inline-actions"><button type="button" className="secondary-button" onClick={() => { setName(channel.name); setTopic(channel.topic); }}>Reset</button><button type="submit" className="primary-button" disabled={saving || Boolean(nameProblem)}>{saving ? "Saving…" : "Save"}</button></div>}
        </form> : <dl className="msg-about">
          <div><dt>Topic</dt><dd>{channel.topic || "No topic"}</dd></div>
        </dl>}
      </section>
      {channel.archivedAt && <p className="msg-archived-note" role="note"><Archive aria-hidden="true" /><span>This channel is archived: it can be read and searched, but not changed.</span></p>}
      <section className="msg-details-section" aria-labelledby={`${fieldId}-members`}>
        <div className="msg-section-head">
          <h3 id={`${fieldId}-members`} className="msg-section-label">Members · {channel.memberCount}</h3>
          {you.canAddPeople && !adding && <button type="button" className="msg-button" onClick={() => setAdding(true)}><UserPlus aria-hidden="true" />Add people</button>}
        </div>
        {adding && <AddPeople channelId={channel.id} onDone={() => setAdding(false)} onAdded={() => { void loadMembers(); }} />}
        {memberError && <p className="file-dialog-error" role="alert">{memberError}</p>}
        {membersError ? <p className="file-dialog-error" role="alert">{membersError}</p> : !members ? <p className="msg-muted" role="status">Loading…</p>
          : <ul className="msg-member-list">
            {members.map((member) => <li key={member.user.id} className="msg-member msg-member-row">
              <Avatar name={member.user.name} url={member.user.avatarUrl} integration={member.user.kind === "integration"} className="msg-avatar msg-avatar-sm" />
              <span className="msg-member-name"><span>{member.user.name}{member.user.id === me ? " (you)" : ""}</span>{member.user.kind === "integration" && <span className="msg-bot-badge">BOT</span>}</span>
              {you.canChangeRoles && member.user.kind === "person"
                ? <Select value={member.role} options={ROLE_OPTIONS} label={`Role of ${member.user.name}`} onChange={(role) => { void changeRole(member, role); }} />
                : <span className="msg-role">{ROLE_LABEL[member.role]}</span>}
              {you.canManage && member.user.id !== me && <button type="button" className="msg-icon-button" aria-label={`Remove ${member.user.name}`} title="Remove from channel" onClick={() => { void remove(member); }}><X /></button>}
            </li>)}
          </ul>}
      </section>
      {(you.canArchive || you.canDelete || you.canConvertTo?.length > 0) && <section className="msg-details-section" aria-labelledby={`${fieldId}-settings`}>
        <h3 id={`${fieldId}-settings`} className="msg-section-label">Settings</h3>
        <ul className="msg-settings-list">
          {onConvert && you.canConvertTo?.includes("private") && <li><button type="button" className="msg-setting" onClick={() => onConvert("private")}><Lock aria-hidden="true" /><span><strong>Make private…</strong><small>Only its members will be able to read it.</small></span></button></li>}
          {onConvert && you.canConvertTo?.includes("public") && <li><button type="button" className="msg-setting" onClick={() => onConvert("public")}><Globe aria-hidden="true" /><span><strong>Make public…</strong><small>Everyone on the team will be able to read its history.</small></span></button></li>}
          {onArchive && you.canArchive && (channel.archivedAt
            ? <li><button type="button" className="msg-setting" onClick={() => { setFootError(null); void onArchive(false).catch((reason) => setFootError(failureText(reason, "Could not unarchive"))); }}><ArchiveRestore aria-hidden="true" /><span><strong>Unarchive channel</strong><small>Members can post in it again.</small></span></button></li>
            : <li><button type="button" className="msg-setting" onClick={() => { void archive(); }}><Archive aria-hidden="true" /><span><strong>Archive channel</strong><small>Read-only and out of everyone's list; it stays searchable.</small></span></button></li>)}
          {onDelete && you.canDelete && <li><button type="button" className="msg-setting danger" onClick={onDelete}><Trash2 aria-hidden="true" /><span><strong>Delete channel…</strong><small>Moves it to the Bin for 30 days.</small></span></button></li>}
        </ul>
      </section>}
    </div>
    <footer className="file-dialog-actions msg-details-foot">
      {footError && <p className="file-dialog-error msg-foot-error" role="alert">{footError}</p>}
      {you.canLeave && <button type="button" className="secondary-button" onClick={() => { void leave(); }}><LogOut />Leave channel</button>}
      {you.canJoin && <button type="button" className="primary-button" onClick={() => { setFootError(null); void onJoin().then(onClose, (reason) => setFootError(failureText(reason, "Could not join"))); }}><LogIn />Join channel</button>}
    </footer>
  </ModalDialog>;
}

function AddPeople({ channelId, onDone, onAdded }: { channelId: string; onDone: () => void; onAdded: () => void }) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<AddableUser[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      messagesApi.loadAddable(channelId, query.trim()).then((result) => { if (live) { setUsers(result.users); setError(null); } }, (reason) => { if (live) setError(failureText(reason, "Could not search people")); });
    }, query ? 200 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [channelId, query]);
  const add = async (user: AddableUser) => {
    setBusy(user.id);
    setError(null);
    try {
      await messagesApi.addMembers(channelId, [user.id]);
      setUsers((current) => current?.filter((item) => item.id !== user.id) ?? null);
      onAdded();
      inputRef.current?.focus();
    } catch (reason) { setError(failureText(reason, `Could not add ${user.name}`)); } finally { setBusy(null); }
  };
  return <div className="msg-add-people">
    <div className="msg-sheet-search">
      <Search aria-hidden="true" />
      <input ref={inputRef} type="search" value={query} placeholder="Search people and integrations" aria-label="Search people to add" autoFocus onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && !query) { event.preventDefault(); event.stopPropagation(); onDone(); } }} />
      <button type="button" className="msg-icon-button" aria-label="Done adding people" title="Done" onClick={onDone}><X /></button>
    </div>
    {error && <p className="file-dialog-error" role="alert">{error}</p>}
    {users && (users.length ? <ul className="msg-member-list">
      {users.map((user) => <li key={user.id} className="msg-member">
        <Avatar name={user.name} url={user.avatarUrl} integration={user.kind === "integration"} className="msg-avatar msg-avatar-sm" />
        <span className="msg-member-name"><span>{user.name}</span>{user.kind === "integration" ? <span className="msg-bot-badge">BOT</span> : <span className="msg-role-hint">{user.role}</span>}</span>
        <button type="button" className="msg-button" disabled={busy === user.id} onClick={() => { void add(user); }}>{busy === user.id ? "Adding…" : "Add"}</button>
      </li>)}
    </ul> : <p className="msg-muted">{query ? "Nobody matches who is not in the channel already." : "Everyone is in the channel already."}</p>)}
  </div>;
}

// ---------------------------------------------------------------- the phone's action sheet

/** Clicks on the action sheet's scrim, × or actions this soon after it opened are the long press's finger lifting (B5). */
export const SHEET_CLICK_GRACE_MS = 400;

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
      {onForward && <li><button type="button" onClick={run(onForward)}><Forward aria-hidden="true" />Forward message…</button></li>}
      {onPin && <li><button type="button" onClick={run(() => onPin(!message.pinned))}>{message.pinned ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}{message.pinned ? "Unpin from conversation" : "Pin to conversation"}</button></li>}
      <li><button type="button" onClick={run(onCopyLink)}><Link aria-hidden="true" />Copy link</button></li>
      <li><button type="button" onClick={run(onCopyText)}><Copy aria-hidden="true" />Copy text</button></li>
      {canMarkUnread && !inThread && <li><button type="button" onClick={run(onMarkUnread)}><CircleDot aria-hidden="true" />Mark unread</button></li>}
      {((own && canPost) || canManage) && <li><button type="button" className="danger" onClick={run(onDelete)}><Trash2 aria-hidden="true" />Delete message…</button></li>}
    </ul>
  </ModalDialog>;
}

// ---------------------------------------------------------------- a DM's people (D1537)

/**
 * A DM's or group DM's people: no roles, no add or remove, no leave (fixed membership); "Close
 * conversation" hides it from your list until its next message.
 */
export function DmPeopleSheet({ channel, me, title, onClose, onHide, onConvert, hidden = false }: { channel: ChannelView; me: string; title: string; onClose: () => void; onHide: () => Promise<void>; onConvert?: () => void; hidden?: boolean }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.details}:${channel.id}` });
  const [members, setMembers] = useState<ChannelMemberView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [footError, setFootError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    messagesApi.loadMembers(channel.id).then((result) => { if (live) setMembers(result.members); }, (reason) => { if (live) setError(failureText(reason, "Could not load the people")); });
    return () => { live = false; };
  }, [channel.id]);
  const people = members ? [...members].sort((left, right) => Number(left.user.id === me) - Number(right.user.id === me) || left.user.name.localeCompare(right.user.name)) : null;
  if (hidden) return null;
  return <ModalDialog title={title} eyebrow={channel.kind === "group_dm" ? "Group conversation" : "Direct message"} onClose={onClose} variant="sheet" className="msg-dialog msg-details msg-dm-people">
    <div className="file-dialog-body msg-sheet-body">
      <section className="msg-details-section">
        <h3 className="msg-section-label">People · {channel.memberCount}</h3>
        {error ? <p className="file-dialog-error" role="alert">{error}</p> : !people ? <p className="msg-muted" role="status">Loading…</p>
          : <ul className="msg-member-list">
            {people.map((member) => <li key={member.user.id} className="msg-member">
              <Avatar name={member.user.name} url={member.user.avatarUrl} integration={member.user.kind === "integration"} className="msg-avatar msg-avatar-sm" />
              <span className="msg-member-name"><span>{member.user.name}{member.user.id === me ? " (you)" : ""}</span></span>
            </li>)}
          </ul>}
        <p className="msg-muted msg-dm-fixed">{channel.kind === "group_dm" && onConvert && channel.you.canConvertTo?.includes("private")
          ? "The people in a group conversation stay the same. To add people, make it a private channel."
          : "The people in a direct message stay the same. To talk with someone else too, start a new conversation."}</p>
      </section>
      {channel.kind === "group_dm" && onConvert && channel.you.canConvertTo?.includes("private") && <section className="msg-details-section">
        <ul className="msg-settings-list">
          <li><button type="button" className="msg-setting" onClick={onConvert}><Lock aria-hidden="true" /><span><strong>Convert to private channel…</strong><small>Give it a name, keep its history and people, and add more people later.</small></span></button></li>
        </ul>
      </section>}
    </div>
    {channel.you.canHide && <footer className="file-dialog-actions msg-details-foot">
      {footError && <p className="file-dialog-error msg-foot-error" role="alert">{footError}</p>}
      <button type="button" className="secondary-button" onClick={() => { setFootError(null); void onHide().catch((reason) => setFootError(failureText(reason, "Could not close the conversation"))); }}><X />Close conversation</button>
    </footer>}
  </ModalDialog>;
}
