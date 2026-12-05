import { useCallback, useEffect, useId, useRef, useState } from "react";
import { CircleDot, Copy, Hash, Link, LogIn, LogOut, Lock, MessageSquareText, Pencil, Search, Trash2, UserPlus, X } from "lucide-react";
import { REACTIONS, type ReactionKey } from "../../shared/reactions";
import {
  channelNameProblem, MESSAGE_LIMITS, normalizeChannelName, type AddableUser, type BrowseChannel, type ChannelMemberView, type ChannelView, type MemberRole, type MessageView
} from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { whenHistorySettled } from "../historyDialogs";
import { Avatar } from "../ui/Avatar";
import { Select } from "../ui/Select";
import { notify } from "../ui/notify";
import * as messagesApi from "./api";
import { failureText } from "./api";

/**
 * The Messages sheets and dialogs (docs/plan/MESSAGES.md §5.6): Browse channels, Create channel, the
 * channel's details (about, members with roles, add people, leave or join), and the phone's message
 * action sheet. Each is a history layer (useHistoryDialogGuard): Back closes it, not the page.
 * Every access-dependent control follows the channel's `you` (D1508), never the team role alone.
 */

// ---------------------------------------------------------------- create

/** Each sheet names its history layer (H3) so Forward can open it again after Back closed it and the page moved on. */
export const LAYER = { create: "messages.create", browse: "messages.browse", details: "messages.details", action: "messages.action" } as const;

export function CreateChannelDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (input: { name: string; kind: "public" | "private"; topic?: string }) => Promise<void> }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.create}:new` });
  const [raw, setRaw] = useState("");
  const [kind, setKind] = useState<"public" | "private">("public");
  const [topic, setTopic] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const name = normalizeChannelName(raw);
  const problem = channelNameProblem(name);
  const submit = async () => {
    setTouched(true);
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try { await onCreate({ name, kind, ...(topic.trim() ? { topic: topic.trim() } : {}) }); } catch (reason) { setError(failureText(reason, "Could not create the channel")); setBusy(false); }
  };
  return <ModalDialog title="Create a channel" eyebrow="Messages" onClose={onClose} busy={busy} className="msg-dialog">
    <form className="file-dialog-form msg-form" onSubmit={(event) => { event.preventDefault(); void submit(); }} noValidate>
      <label htmlFor={nameId}>Name</label>
      <div className="msg-name-field">
        <span aria-hidden="true">#</span>
        <input id={nameId} value={raw} maxLength={MESSAGE_LIMITS.channelName + 20} autoFocus autoComplete="off" spellCheck={false} placeholder="e.g. plan-budget"
          aria-invalid={touched && problem ? true : undefined} aria-describedby={`${nameId}-hint`} onChange={(event) => { setRaw(event.target.value); setError(null); }} onBlur={() => setTouched(Boolean(raw))} />
      </div>
      <p id={`${nameId}-hint`} className={touched && problem ? "file-dialog-error" : "file-dialog-hint"}>
        {touched && problem ? problem : raw && name !== raw ? `Will be #${name || "…"}` : "Lower-case letters, numbers, - and _."}
      </p>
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

export function BrowseSheet({ onClose, onOpen, onJoin }: { onClose: () => void; onOpen: (channel: BrowseChannel) => void; onJoin: (channel: BrowseChannel) => Promise<void> }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.browse}:all` });
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ channels: BrowseChannel[]; nextCursor: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState<string | null>(null);
  const searchId = useId();
  const load = useCallback(async (q: string, cursor: string | null = null) => {
    try {
      const page = await messagesApi.browseChannels(q, cursor);
      setResult((current) => cursor && current ? { channels: [...current.channels, ...page.channels], nextCursor: page.nextCursor } : page);
      setError(null);
    } catch (reason) { setError(failureText(reason, "Could not load the channels")); }
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => { void load(query.trim()); }, query ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);
  return <ModalDialog title="Browse channels" eyebrow="Messages" onClose={onClose} variant="sheet" className="msg-dialog msg-browse">
    <div className="msg-sheet-search">
      <Search aria-hidden="true" />
      <input id={searchId} type="search" value={query} placeholder="Search public channels" aria-label="Search public channels" autoFocus onChange={(event) => setQuery(event.target.value)} />
    </div>
    <div className="file-dialog-body msg-sheet-body">
      {error ? <p className="file-dialog-error" role="alert">{error}</p>
        : !result ? <p className="msg-muted" role="status">Loading…</p>
          : !result.channels.length ? <p className="msg-muted" role="status">{query ? "No public channel matches." : "No public channels yet."}</p>
            : <ul className="msg-browse-list">
              {result.channels.map((channel) => <li key={channel.id} className="msg-browse-row">
                <button type="button" className="msg-browse-open" onClick={() => onOpen(channel)}>
                  <span className="msg-browse-name"><Hash aria-hidden="true" /><span>{channel.name}</span></span>
                  <span className="msg-browse-meta">{channel.joined ? "Joined · " : ""}{channel.memberCount} {channel.memberCount === 1 ? "member" : "members"}{channel.topic ? ` · ${channel.topic}` : ""}</span>
                </button>
                {!channel.joined && <button type="button" className="msg-button" disabled={joining === channel.id} onClick={() => {
                  setJoining(channel.id);
                  void onJoin(channel).catch((reason) => notify.error(failureText(reason, "Could not join"))).finally(() => setJoining(null));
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
  channel: ChannelView;
  me: string;
  onClose: () => void;
  onRename: (patch: { name?: string; topic?: string }) => Promise<void>;
  onLeave: () => Promise<void>;
  onJoin: () => Promise<void>;
  askConfirm: (request: { title: string; message: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;
};

export function DetailsSheet({ channel, me, onClose, onRename, onLeave, onJoin, askConfirm }: DetailsProps) {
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
    try { await onRename(patch); notify.success("Channel updated"); } catch (reason) { setAboutError(failureText(reason, "Could not save")); } finally { setSaving(false); }
  };
  const changeRole = async (member: ChannelMemberView, role: MemberRole) => {
    try { await messagesApi.setMemberRole(channel.id, member.user.id, role); await loadMembers(); } catch (reason) { notify.error(failureText(reason, "Could not change the role")); }
  };
  const remove = async (member: ChannelMemberView) => {
    if (!await askConfirm({ title: `Remove ${member.user.name}?`, message: `${member.user.name} will no longer read or post in #${channel.name}.`, confirmLabel: "Remove", danger: true })) return;
    try { await messagesApi.removeMember(channel.id, member.user.id); await loadMembers(); } catch (reason) { notify.error(failureText(reason, "Could not remove them")); }
  };
  const leave = async () => {
    if (!await askConfirm({ title: `Leave #${channel.name}?`, message: channel.kind === "private" ? "You will need someone in it to add you again." : "You can join again from Browse channels.", confirmLabel: "Leave", danger: true })) return;
    try { await onLeave(); } catch (reason) { notify.error(failureText(reason, "Could not leave")); }
  };
  const dirty = normalized !== channel.name || topic.trim() !== channel.topic;

  return <ModalDialog title={`#${channel.name}`} eyebrow={channel.kind === "private" ? "Private channel" : "Public channel"} onClose={onClose} variant="sheet" className="msg-dialog msg-details">
    <div className="file-dialog-body msg-sheet-body">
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
      <section className="msg-details-section" aria-labelledby={`${fieldId}-members`}>
        <div className="msg-section-head">
          <h3 id={`${fieldId}-members`} className="msg-section-label">Members · {channel.memberCount}</h3>
          {you.canAddPeople && !adding && <button type="button" className="msg-button" onClick={() => setAdding(true)}><UserPlus aria-hidden="true" />Add people</button>}
        </div>
        {adding && <AddPeople channelId={channel.id} onDone={() => setAdding(false)} onAdded={() => { void loadMembers(); }} />}
        {membersError ? <p className="file-dialog-error" role="alert">{membersError}</p> : !members ? <p className="msg-muted" role="status">Loading…</p>
          : <ul className="msg-member-list">
            {members.map((member) => <li key={member.user.id} className="msg-member">
              <Avatar name={member.user.name} url={member.user.avatarUrl} integration={member.user.kind === "integration"} className="msg-avatar msg-avatar-sm" />
              <span className="msg-member-name"><span>{member.user.name}{member.user.id === me ? " (you)" : ""}</span>{member.user.kind === "integration" && <span className="msg-bot-badge">BOT</span>}</span>
              {you.canChangeRoles && member.user.kind === "person"
                ? <Select value={member.role} options={ROLE_OPTIONS} label={`Role of ${member.user.name}`} onChange={(role) => { void changeRole(member, role); }} />
                : <span className="msg-role">{ROLE_LABEL[member.role]}</span>}
              {you.canManage && member.user.id !== me && <button type="button" className="msg-icon-button" aria-label={`Remove ${member.user.name}`} title="Remove from channel" onClick={() => { void remove(member); }}><X /></button>}
            </li>)}
          </ul>}
      </section>
    </div>
    <footer className="file-dialog-actions msg-details-foot">
      {you.canLeave && <button type="button" className="secondary-button" onClick={() => { void leave(); }}><LogOut />Leave channel</button>}
      {you.canJoin && <button type="button" className="primary-button" onClick={() => { void onJoin().then(onClose, (reason) => notify.error(failureText(reason, "Could not join"))); }}><LogIn />Join channel</button>}
    </footer>
  </ModalDialog>;
}

function AddPeople({ channelId, onDone, onAdded }: { channelId: string; onDone: () => void; onAdded: () => void }) {
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState<AddableUser[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      messagesApi.loadAddable(channelId, query.trim()).then((result) => { if (live) setUsers(result.users); }, (reason) => { if (live) notify.error(failureText(reason, "Could not search people")); });
    }, query ? 200 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [channelId, query]);
  const add = async (user: AddableUser) => {
    setBusy(user.id);
    try {
      await messagesApi.addMembers(channelId, [user.id]);
      setUsers((current) => current?.filter((item) => item.id !== user.id) ?? null);
      onAdded();
      inputRef.current?.focus();
    } catch (reason) { notify.error(failureText(reason, "Could not add them")); } finally { setBusy(null); }
  };
  return <div className="msg-add-people">
    <div className="msg-sheet-search">
      <Search aria-hidden="true" />
      <input ref={inputRef} type="search" value={query} placeholder="Search people and integrations" aria-label="Search people to add" autoFocus onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && !query) { event.preventDefault(); event.stopPropagation(); onDone(); } }} />
      <button type="button" className="msg-icon-button" aria-label="Done adding people" title="Done" onClick={onDone}><X /></button>
    </div>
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

type ActionSheetProps = {
  message: MessageView;
  me: string;
  canPost: boolean;
  canManage: boolean;
  inThread: boolean;
  onClose: () => void;
  onReact: (emoji: ReactionKey) => void;
  onReply: () => void;
  onEdit: () => void;
  onCopyLink: () => void;
  onCopyText: () => void;
  onMarkUnread: () => void;
  onDelete: () => void;
};

export function ActionSheet({ message, me, canPost, canManage, inThread, onClose, onReact, onReply, onEdit, onCopyLink, onCopyText, onMarkUnread, onDelete }: ActionSheetProps) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.action}:${message.id}${inThread ? ".t" : ""}` });
  const own = message.author?.id === me && message.kind === "user";
  // The sheet's history layer goes first (its sentinel), then the action (a thread route, a confirm).
  const run = (action: () => void) => () => { onClose(); window.setTimeout(() => { whenHistorySettled(action); }, 0); };
  return <ModalDialog title={message.author?.name ?? "Message"} eyebrow="Message" onClose={onClose} className="msg-dialog msg-action-sheet">
    {canPost && <div className="msg-quick-reactions" role="group" aria-label="React">
      {REACTIONS.slice(0, 6).map((reaction) => <button key={reaction.key} type="button" className={message.reactions.some((item) => item.emoji === reaction.key && item.reacted) ? "pressed" : ""}
        aria-label={reaction.label} aria-pressed={message.reactions.some((item) => item.emoji === reaction.key && item.reacted)} onClick={run(() => onReact(reaction.key))}><span aria-hidden="true">{reaction.glyph}</span></button>)}
    </div>}
    <ul className="msg-action-list">
      {canPost && !inThread && <li><button type="button" onClick={run(onReply)}><MessageSquareText aria-hidden="true" />Reply in thread</button></li>}
      {own && canPost && !message.blocks && <li><button type="button" onClick={run(onEdit)}><Pencil aria-hidden="true" />Edit message</button></li>}
      <li><button type="button" onClick={run(onCopyLink)}><Link aria-hidden="true" />Copy link</button></li>
      <li><button type="button" onClick={run(onCopyText)}><Copy aria-hidden="true" />Copy text</button></li>
      {canPost && !inThread && !own && <li><button type="button" onClick={run(onMarkUnread)}><CircleDot aria-hidden="true" />Mark unread</button></li>}
      {((own && canPost) || canManage) && <li><button type="button" className="danger" onClick={run(onDelete)}><Trash2 aria-hidden="true" />Delete message…</button></li>}
    </ul>
  </ModalDialog>;
}
