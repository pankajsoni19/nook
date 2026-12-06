import { memo, useMemo, useRef, type ReactNode } from "react";
import { Archive, AtSign, BellOff, Compass, Hash, Lock, MessagesSquare, Plus, Search, SquarePen, Star, X } from "lucide-react";
import { defaultNotifyLevel, isDmKind, type ChannelSummary, type MembershipPatch, type MessageAuthor } from "../../shared/messages";
import { EmptyState } from "../ui/EmptyState";
import { Avatar } from "../ui/Avatar";
import { conversationTitle, countLabel, dmBot, listSections } from "./dmModel";
import { rowLook, type SettingsState } from "./settingsModel";
import { RowSettingsMenu } from "./ChannelSettings";

/**
 * The channel column (docs/plan/MESSAGES.md §5.6 "Channel list", §7.2, §7.5; D1516, D1537, D1540):
 * "Search messages", the Threads and Mentions views with their unread counts, "Browse channels", the
 * "Channels" section with its +, and "Direct messages" (newest activity first) with its +. Unread
 * channels are bold and bright; a yellow count is what is addressed to you (mentions; every unread
 * message in a DM). A DM row closes from its × (hover or focus) or its phone row. 30 px rows on a
 * computer, 44 px on a phone.
 */

/** A public channel open for a preview (not one of yours): a temporary row while it is open (Slack). */
export type PreviewChannel = Pick<ChannelSummary, "id" | "shortId" | "kind" | "name" | "href"> & { archived?: boolean };

type Row = PreviewChannel & { unread: boolean; mentionCount: number; preview: boolean; summary: ChannelSummary | null; lastSeq?: number; activitySeq?: number; starred?: boolean; muted?: boolean };

/** Your channels, plus the previewed one in its place by name (it never duplicates one of yours). */
export function listRows(channels: readonly ChannelSummary[], preview: PreviewChannel | null): Row[] {
  const rows: Row[] = channels.map((channel) => ({ ...channel, preview: false, summary: channel }));
  if (preview && !channels.some((item) => item.id === preview.id)) {
    rows.push({ id: preview.id, shortId: preview.shortId, kind: preview.kind, name: preview.name, href: preview.href, unread: false, mentionCount: 0, preview: true, summary: null, archived: preview.archived });
    rows.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }
  return rows;
}

export type ListView = "threads" | "mentions" | "search" | null;

type ChannelListProps = {
  channels: readonly ChannelSummary[];
  /** The public channel being previewed, shown as a temporary row (null when none). */
  preview?: PreviewChannel | null;
  activeId: string | null;
  /** The module view on screen (its row is the active one). */
  view?: ListView;
  me?: string;
  ready: boolean;
  /** Your list could not load (the page says why). */
  failed?: boolean;
  canBrowse: boolean;
  canCreate: boolean;
  /** The empty list offers Create or Browse (not when the page beside it already does: a computer at /messages). */
  emptyAction?: boolean;
  /** Followed threads with unread replies; unread mentions outside DMs. */
  threadsCount?: number;
  mentionsCount?: number;
  onOpen: (channel: PreviewChannel) => void;
  onBrowse: () => void;
  onCreate: () => void;
  onThreads?: () => void;
  onMentions?: () => void;
  onSearch?: () => void;
  onNewMessage?: () => void;
  onHide?: (channel: ChannelSummary) => void;
  /** MSG-C (D1557, D1558): your level, mute or star from a row's ⋯ (computers). */
  onSettings?: (channel: ChannelSummary, patch: MembershipPatch) => void;
  /** Phones: a long press on a row opens the same choices as a sheet. */
  onRowSheet?: (channel: ChannelSummary) => void;
};

const settingsOf = (summary: ChannelSummary): SettingsState => ({ kind: summary.kind, notify: summary.notify ?? defaultNotifyLevel(summary.kind), notifyIsDefault: summary.notifyIsDefault ?? true, muted: Boolean(summary.muted), starred: Boolean(summary.starred) });

/** A long press (touch only) on a list row; a move cancels it, and the click after it is swallowed. */
function useRowLongPress(onLongPress: (() => void) | undefined) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  if (!onLongPress) return { fired, handlers: {} };
  const clear = () => { if (timer.current !== null) window.clearTimeout(timer.current); timer.current = null; start.current = null; };
  return {
    fired,
    handlers: {
      onPointerDown: (event: React.PointerEvent) => {
        if (event.pointerType !== "touch") return;
        fired.current = false;
        start.current = { x: event.clientX, y: event.clientY };
        timer.current = window.setTimeout(() => { timer.current = null; fired.current = true; onLongPress(); }, 480);
      },
      onPointerMove: (event: React.PointerEvent) => { if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) clear(); },
      onPointerUp: clear,
      onPointerCancel: clear,
      onContextMenu: (event: React.MouseEvent) => { if (fired.current || timer.current !== null) event.preventDefault(); }
    }
  };
}

/** One conversation row (a channel or a DM) with its settings ⋯ and, on phones, its long press. */
function ConversationRow({ row, me, active, icon, title, label, onOpen, onSettings, onRowSheet, trailing }: {
  row: Row; me: string; active: boolean; icon: ReactNode; title: string; label: string | undefined;
  onOpen: (channel: PreviewChannel) => void; onSettings?: ChannelListProps["onSettings"]; onRowSheet?: ChannelListProps["onRowSheet"]; trailing?: ReactNode;
}) {
  const summary = row.summary;
  const look = rowLook(row);
  const press = useRowLongPress(summary && onRowSheet ? () => onRowSheet(summary) : undefined);
  const dm = isDmKind(row.kind);
  return <li className={`msg-row-item${dm ? " msg-dm-item" : ""}`}>
    <a href={row.href} className={`msg-channel-row${dm ? " msg-dm-row" : ""}${active ? " active" : ""}${look.bold ? " unread" : ""}${look.muted ? " muted" : ""}${row.preview ? " preview" : ""}`} aria-current={active ? "page" : undefined}
      aria-label={label} title={row.preview ? (row.archived ? "Archived channel" : "You are previewing this channel") : dm ? title : undefined} {...press.handlers}
      onClick={(event) => {
        if (press.fired.current) { event.preventDefault(); press.fired.current = false; return; }
        if (!plainClick(event)) return;
        event.preventDefault();
        onOpen(row);
      }}>
      {icon}
      <span className="msg-channel-name">{title}</span>
      {dm && summary && dmBot(summary, me) && <span className="msg-bot-badge">BOT</span>}
      {look.muted && <BellOff className="msg-muted-icon" aria-hidden="true" />}
      {look.count > 0 && <span className="msg-mention-badge" aria-hidden="true">{countLabel(look.count)}</span>}
    </a>
    {summary && onSettings && <RowSettingsMenu name={dm ? title : `#${title}`} state={settingsOf(summary)} onChange={(patch) => onSettings(summary, patch)} />}
    {trailing}
  </li>;
}

/**
 * A row re-renders only when what it shows changes (closing QA C: a cached switch re-rendered every row,
 * its icons and ⋯ menu included, only to move "active"). A listed row is its summary (replaced when it
 * changes); a previewed one is compared field by field. Callbacks are ChannelList's stable ones.
 */
const sameRow = (a: Row, b: Row) => a.summary ? a.summary === b.summary && !b.preview
  : !b.summary && a.id === b.id && a.name === b.name && a.kind === b.kind && a.href === b.href && a.archived === b.archived;
const ListRow = memo(ConversationRow, (a, b) => sameRow(a.row, b.row) && a.active === b.active && a.title === b.title && a.label === b.label && a.me === b.me
  && a.onOpen === b.onOpen && a.onSettings === b.onSettings && a.onRowSheet === b.onRowSheet && Boolean(a.trailing) === Boolean(b.trailing));

const plainClick = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export const ChannelList = memo(function ChannelList({ channels, preview = null, activeId, view = null, me = "", ready, failed = false, canBrowse, canCreate, emptyAction = true, threadsCount = 0, mentionsCount = 0,
  onOpen, onBrowse, onCreate, onThreads, onMentions, onSearch, onNewMessage, onHide, onSettings, onRowSheet }: ChannelListProps) {
  const rows = listRows(channels, preview);
  // D1558: a Starred section first, only when something is starred (channels and DMs together).
  const { starred, channels: channelRows, dms } = listSections(rows);
  // Stable callbacks that call the latest props (the parent passes fresh arrows each render), so rows can skip.
  const latest = useRef({ onOpen, onSettings, onRowSheet, onHide });
  latest.current = { onOpen, onSettings, onRowSheet, onHide };
  const stable = useMemo(() => ({
    open: (channel: PreviewChannel) => latest.current.onOpen(channel),
    settings: (channel: ChannelSummary, patch: MembershipPatch) => latest.current.onSettings?.(channel, patch),
    rowSheet: (channel: ChannelSummary) => latest.current.onRowSheet?.(channel),
    hide: (channel: ChannelSummary) => latest.current.onHide?.(channel)
  }), []);
  const settingsProp = onSettings ? stable.settings : undefined;
  const rowSheetProp = onRowSheet ? stable.rowSheet : undefined;
  const channelRow = (channel: Row) => {
    const Icon = channel.archived ? Archive : channel.kind === "private" ? Lock : Hash;
    const look = rowLook(channel);
    return <ListRow key={channel.id} row={channel} me={me} active={channel.id === activeId} icon={<Icon aria-hidden="true" />} title={channel.name} onOpen={stable.open} onSettings={settingsProp} onRowSheet={rowSheetProp}
      label={look.count > 0 ? `${channel.name}, ${look.count} ${look.count === 1 ? "mention" : "mentions"}${look.muted ? ", muted" : ""}` : look.bold ? `${channel.name}, unread` : channel.preview ? `${channel.name}, ${channel.archived ? "archived" : "previewing"}` : look.muted ? `${channel.name}, muted` : undefined} />;
  };
  const dmRow = (row: Row) => {
    const summary = row.summary!;
    const title = conversationTitle(summary, me);
    const look = rowLook(row);
    return <ListRow key={row.id} row={row} me={me} active={row.id === activeId} icon={<DmAvatar people={summary.people} me={me} />} title={title} onOpen={stable.open} onSettings={settingsProp} onRowSheet={rowSheetProp}
      label={look.count > 0 ? `${title}, ${look.count} unread` : look.bold ? `${title}, unread` : look.muted ? `${title}, muted` : title}
      trailing={onHide && <button type="button" className="msg-dm-close" aria-label={`Close conversation with ${title}`} title="Close conversation" onClick={() => stable.hide(summary)}><X /></button>} />;
  };
  const viewRow = (id: "threads" | "mentions", label: string, Icon: typeof Hash, count: number, onClick?: () => void) => onClick && <a href={`/messages/${id}`}
    className={`msg-channel-row msg-view-row${view === id ? " active" : ""}${count > 0 ? " unread" : ""}`} aria-current={view === id ? "page" : undefined}
    aria-label={count > 0 ? `${label}, ${count} unread` : undefined} onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); onClick(); }}>
    <Icon aria-hidden="true" /><span className="msg-channel-name">{label}</span>
    {count > 0 && <span className="msg-mention-badge" aria-hidden="true">{countLabel(count)}</span>}
  </a>;
  return <nav className="msg-channels" aria-label="Channels">
    {onSearch && <button type="button" className={`msg-search-button${view === "search" ? " active" : ""}`} onClick={onSearch} aria-label="Search messages" title="Search messages">
      <Search aria-hidden="true" /><span>Search messages</span>
    </button>}
    {viewRow("threads", "Threads", MessagesSquare, threadsCount, onThreads)}
    {viewRow("mentions", "Mentions", AtSign, mentionsCount, onMentions)}
    {canBrowse && <button type="button" className="msg-browse-button" onClick={onBrowse}><Compass aria-hidden="true" />Browse channels</button>}
    {ready && starred.length > 0 && <>
      <div className="msg-channels-head msg-starred-head">
        <h2 className="msg-section-label"><Star aria-hidden="true" />Starred</h2>
      </div>
      <ul className="msg-channel-rows msg-starred-rows">{starred.map((row) => isDmKind(row.kind) ? dmRow(row) : channelRow(row))}</ul>
    </>}
    {/* Review C: while the list loads only a skeleton shows (its own element); the heading and rows arrive
        new with the list, so a Starred section above them moves nothing that was painted (load shift 0). */}
    {(ready || failed) && <div className="msg-channels-head">
      <h2 className="msg-section-label">Channels</h2>
      {canCreate && <button type="button" className="msg-icon-button msg-create" aria-label="Create a channel" title="Create a channel" onClick={onCreate}><Plus /></button>}
    </div>}
    {failed && !ready ? <p className="msg-muted msg-list-note">Your channels could not load.</p>
      : !ready ? <ul key="loading" className="msg-channel-rows msg-channel-loading" aria-hidden="true">{[64, 48, 72].map((width) => <li key={width} className="msg-channel-skeleton"><span style={{ width: `${width}%` }} /></li>)}</ul>
      : channelRows.length === 0 && starred.length > 0 ? <p className="msg-muted msg-list-note">All your channels are starred.</p>
      : channelRows.length === 0 ? (emptyAction && !dms.length ? <EmptyState compact as="h3" icon={Hash} title="No channels yet"
        action={canCreate ? { label: "Create channel", icon: Plus, onClick: onCreate } : canBrowse ? { label: "Browse channels", icon: Compass, onClick: onBrowse } : undefined}>
        {canCreate ? "Start one for a team or a topic." : canBrowse ? "Join a public channel to start." : "Someone has to add you to a channel."}
      </EmptyState>
        // The page beside it already says what to do (a computer at /messages): one quiet line, not a second empty state.
        : <p className="msg-muted msg-list-note">No channels yet.</p>)
        : <ul key="rows" className="msg-channel-rows">{channelRows.map(channelRow)}</ul>}
    {ready && (onNewMessage || dms.length > 0) && <>
      <div className="msg-channels-head msg-dms-head">
        <h2 className="msg-section-label">Direct messages</h2>
        {onNewMessage && <button type="button" className="msg-icon-button msg-create" aria-label="New message" title="New message" onClick={onNewMessage}><Plus /></button>}
      </div>
      {dms.length ? <ul className="msg-channel-rows msg-dm-rows">{dms.map(dmRow)}</ul>
        : starred.some((row) => isDmKind(row.kind)) ? null : <button type="button" className="msg-browse-button msg-new-message" onClick={onNewMessage}><SquarePen aria-hidden="true" />New message</button>}
    </>}
  </nav>;
});

/**
 * A DM's picture: the other person's avatar. A group shows how many other people are in it (Slack's
 * square with a number) in the list and the header; the intro shows their faces, overlapping.
 */
export function DmAvatar({ people, me, size = "row" }: { people: readonly MessageAuthor[]; me: string; size?: "row" | "header" | "intro" }) {
  const others = people.filter((person) => person.id !== me);
  const shown = others.length ? others : people;
  if (shown.length <= 1) {
    const person = shown[0];
    return <span className={`msg-dm-avatar msg-dm-avatar-${size}`} aria-hidden="true"><Avatar name={person?.name ?? "?"} url={person?.avatarUrl ?? null} integration={person?.kind === "integration"} className="msg-avatar" /></span>;
  }
  if (size === "intro") return <span className="msg-dm-avatar msg-dm-avatar-intro msg-dm-pile" aria-hidden="true">
    {shown.slice(0, 4).map((person) => <Avatar key={person.id} name={person.name} url={person.avatarUrl} className="msg-avatar" />)}
    {shown.length > 4 && <span className="msg-avatar msg-dm-more">+{shown.length - 4}</span>}
  </span>;
  return <span className={`msg-dm-avatar msg-dm-avatar-${size} msg-dm-group`} aria-hidden="true">{shown.length}</span>;
}

export { isDmKind };
