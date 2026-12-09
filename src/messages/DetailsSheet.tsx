import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Archive, ArchiveRestore, Crown, Globe, Lock, LogIn, LogOut, Search, Trash2, UserPlus, X } from "lucide-react";
import { channelNameProblem, MESSAGE_LIMITS, normalizeChannelName, type AddableUser, type ChannelMemberView, type ChannelView, type MemberRole } from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { Avatar } from "../ui/Avatar";
import { Select } from "../ui/Select";
import * as messagesApi from "./api";
import { failureText } from "./api";
import { HistoryDialogReopen } from "../ui/useHistoryDialogGuard";
import { IntegrationDialog, IntegrationsSection, useChannelWebhooks, useHookDialogReopen, type HookDialog } from "./Integrations";

/**
 * A conversation's details (docs/plan/MESSAGES.md §5.6): a channel's about, members with roles, add
 * people, settings, leave or join; a DM's people. Loaded when first opened (MSG-D: out of the main
 * Messages chunk, which keeps its 60 KB budget). Each is a history layer: Back closes it.
 */

// ---------------------------------------------------------------- details

const ROLE_LABEL: Record<MemberRole, string> = { owner: "Owner", manager: "Manager", member: "Member" };
const ROLE_OPTIONS = (["owner", "manager", "member"] as const).map((role) => ({ value: role, label: ROLE_LABEL[role] }));

type DetailsProps = {
  /** A dialog opened from the sheet (a conversion) is on top: the sheet steps aside but keeps its history layer (Back returns to it). */
  hidden?: boolean;
  /** MSG-C (D1556, D1559): archive or unarchive, move to the Bin, make private or public (owners). */
  onArchive?: (on: boolean) => Promise<void>;
  /** Called once the person confirmed the move to the Bin (the sheet asks). */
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
  /** MSG-D: your team role is admin (the switch-off lines link to Settings → Workspace), and how to get there. */
  admin?: boolean;
  onOpenSettings?: () => void;
  /** The history layer's name (Sheets.tsx LAYER.details + the channel id), so Forward can reopen it. */
  layerKey: string;
  /** Opened at a section (the outgoing banner's "See which", a webhook's bell row: Integrations). */
  at?: "integrations";
  /** A webhook to highlight there (from its bell row, review MSG-D B4). */
  webhookId?: string | null;
  /** The channel's channel.updated frames: Integrations reload on each (an admin's switch change, review MSG-D B9). */
  frame?: number;
};

export function DetailsSheet({ channel, me, onClose, onRename, onLeave, onJoin, onClaimed, askConfirm, onArchive, onDelete, onConvert, hidden = false, admin = false, onOpenSettings, layerKey, at, webhookId = null, frame = 0 }: DetailsProps) {
  useHistoryDialogGuard(true, onClose, { layerKey });
  // MSG-D: the channel's webhooks (managers) or what leaves it (everyone); the dialogs open over the sheet.
  const webhooks = useChannelWebhooks(channel.id, `${frame}|${channel.outgoing?.hosts.join(",")}|${channel.archivedAt}`);
  const [hookDialog, setHookDialog] = useState<HookDialog | null>(null);
  const hookDialogs = useHookDialogReopen(channel.id, setHookDialog);
  const you = channel.you;
  const [members, setMembers] = useState<ChannelMemberView[] | null>(null);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [name, setName] = useState(channel.name);
  const [topic, setTopic] = useState(channel.topic);
  const [saving, setSaving] = useState(false);
  const [aboutError, setAboutError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const fieldId = useId();
  // Opened from the banner: at Integrations, once it has loaded (its height is known then).
  const scrolledTo = useRef(false);
  useEffect(() => {
    if (at !== "integrations" || scrolledTo.current || !webhooks.data) return;
    scrolledTo.current = true;
    // The webhook's own row is scrolled to (and highlighted) by the section.
    if (webhookId && webhooks.data.webhooks.some((hook) => hook.id === webhookId)) return;
    document.getElementById(`${fieldId}-integrations`)?.closest("section")?.scrollIntoView({ block: "start" });
  }, [at, webhooks.data, fieldId, webhookId]);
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
  // "Delete channel…" (owners, D1556): the confirm names the Bin and its 30 days (asked here since MSG-F: the chunk budget).
  const binChannel = async () => {
    if (!onDelete) return;
    if (!await askConfirm({ title: `Delete #${channel.name}?`, message: "It moves to the Bin for 30 days, with its messages, threads, pins and files on messages. While it is there nobody can read it; an owner can restore it from the Bin. After 30 days it is deleted for good.", confirmLabel: "Move to Bin", danger: true })) return;
    onDelete();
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
  // An integrations dialog is on top: the sheet steps aside (its history layer stays: Back returns to it).
  if (hookDialog) return <HistoryDialogReopen.Provider value={hookDialogs.reopen}><IntegrationDialog channel={channel} dialog={hookDialog} onClose={() => setHookDialog(null)} onChanged={webhooks.reload} reopen={hookDialogs.reopen} admin={admin} /></HistoryDialogReopen.Provider>;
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
      {/* MSG-D (D1574, D1575): what other tools post here and where its messages are sent. */}
      <IntegrationsSection channel={channel} state={webhooks} admin={admin} onDialog={hookDialogs.open} onOpenSettings={onOpenSettings} labelId={`${fieldId}-integrations`} highlight={webhookId} />
      {(you.canArchive || you.canDelete || you.canConvertTo?.length > 0) && <section className="msg-details-section" aria-labelledby={`${fieldId}-settings`}>
        <h3 id={`${fieldId}-settings`} className="msg-section-label">Settings</h3>
        <ul className="msg-settings-list">
          {onConvert && you.canConvertTo?.includes("private") && <li><button type="button" className="msg-setting" onClick={() => onConvert("private")}><Lock aria-hidden="true" /><span><strong>Make private…</strong><small>Only its members will be able to read it.</small></span></button></li>}
          {onConvert && you.canConvertTo?.includes("public") && <li><button type="button" className="msg-setting" onClick={() => onConvert("public")}><Globe aria-hidden="true" /><span><strong>Make public…</strong><small>Everyone on the team will be able to read its history.</small></span></button></li>}
          {onArchive && you.canArchive && (channel.archivedAt
            ? <li><button type="button" className="msg-setting" onClick={() => { setFootError(null); void onArchive(false).catch((reason) => setFootError(failureText(reason, "Could not unarchive"))); }}><ArchiveRestore aria-hidden="true" /><span><strong>Unarchive channel</strong><small>Members can post in it again.</small></span></button></li>
            : <li><button type="button" className="msg-setting" onClick={() => { void archive(); }}><Archive aria-hidden="true" /><span><strong>Archive channel</strong><small>Read-only and out of everyone's list; it stays searchable.</small></span></button></li>)}
          {onDelete && you.canDelete && <li><button type="button" className="msg-setting danger" onClick={() => { void binChannel(); }}><Trash2 aria-hidden="true" /><span><strong>Delete channel…</strong><small>Moves it to the Bin for 30 days.</small></span></button></li>}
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

// ---------------------------------------------------------------- a DM's people (D1537)

/**
 * A DM's or group DM's people: no roles, no add or remove, no leave (fixed membership); "Close
 * conversation" hides it from your list until its next message.
 */
export function DmPeopleSheet({ channel, me, title, onClose, onHide, onConvert, hidden = false, layerKey }: { channel: ChannelView; me: string; title: string; onClose: () => void; onHide: () => Promise<void>; onConvert?: () => void; hidden?: boolean; layerKey: string }) {
  useHistoryDialogGuard(true, onClose, { layerKey });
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
