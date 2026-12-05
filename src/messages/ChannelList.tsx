import { memo } from "react";
import { AtSign, Compass, Hash, Lock, MessagesSquare, Plus, Search, SquarePen, X } from "lucide-react";
import { isDmKind, type ChannelSummary, type MessageAuthor } from "../../shared/messages";
import { EmptyState } from "../ui/EmptyState";
import { Avatar } from "../ui/Avatar";
import { conversationTitle, countLabel, splitConversations } from "./dmModel";

/**
 * The channel column (docs/plan/MESSAGES.md §5.6 "Channel list", §7.2, §7.5; D1516, D1537, D1540):
 * "Search messages", the Threads and Mentions views with their unread counts, "Browse channels", the
 * "Channels" section with its +, and "Direct messages" (newest activity first) with its +. Unread
 * channels are bold and bright; a yellow count is what is addressed to you (mentions; every unread
 * message in a DM). A DM row closes from its × (hover or focus) or its phone row. 30 px rows on a
 * computer, 44 px on a phone.
 */

/** A public channel open for a preview (not one of yours): a temporary row while it is open (Slack). */
export type PreviewChannel = Pick<ChannelSummary, "id" | "shortId" | "kind" | "name" | "href">;

type Row = PreviewChannel & { unread: boolean; mentionCount: number; preview: boolean; summary: ChannelSummary | null; lastSeq?: number };

/** Your channels, plus the previewed one in its place by name (it never duplicates one of yours). */
export function listRows(channels: readonly ChannelSummary[], preview: PreviewChannel | null): Row[] {
  const rows: Row[] = channels.map((channel) => ({ ...channel, preview: false, summary: channel }));
  if (preview && !channels.some((item) => item.id === preview.id)) {
    rows.push({ id: preview.id, shortId: preview.shortId, kind: preview.kind, name: preview.name, href: preview.href, unread: false, mentionCount: 0, preview: true, summary: null });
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
};

const plainClick = (event: React.MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export const ChannelList = memo(function ChannelList({ channels, preview = null, activeId, view = null, me = "", ready, failed = false, canBrowse, canCreate, emptyAction = true, threadsCount = 0, mentionsCount = 0,
  onOpen, onBrowse, onCreate, onThreads, onMentions, onSearch, onNewMessage, onHide }: ChannelListProps) {
  const rows = listRows(channels, preview);
  const { channels: channelRows, dms } = splitConversations(rows);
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
    <div className="msg-channels-head">
      <h2 className="msg-section-label">Channels</h2>
      {canCreate && <button type="button" className="msg-icon-button msg-create" aria-label="Create a channel" title="Create a channel" onClick={onCreate}><Plus /></button>}
    </div>
    {failed && !ready ? <p className="msg-muted msg-list-note">Your channels could not load.</p>
      : !ready ? <ul className="msg-channel-rows" aria-hidden="true">{[64, 48, 72].map((width) => <li key={width} className="msg-channel-skeleton"><span style={{ width: `${width}%` }} /></li>)}</ul>
      : channelRows.length === 0 ? (emptyAction && !dms.length ? <EmptyState compact as="h3" icon={Hash} title="No channels yet"
        action={canCreate ? { label: "Create channel", icon: Plus, onClick: onCreate } : canBrowse ? { label: "Browse channels", icon: Compass, onClick: onBrowse } : undefined}>
        {canCreate ? "Start one for a team or a topic." : canBrowse ? "Join a public channel to start." : "Someone has to add you to a channel."}
      </EmptyState>
        // The page beside it already says what to do (a computer at /messages): one quiet line, not a second empty state.
        : <p className="msg-muted msg-list-note">No channels yet.</p>)
        : <ul className="msg-channel-rows">
          {channelRows.map((channel) => {
            const Icon = channel.kind === "private" ? Lock : Hash;
            const active = channel.id === activeId;
            return <li key={channel.id}>
              <a href={channel.href} className={`msg-channel-row${active ? " active" : ""}${channel.unread ? " unread" : ""}${channel.preview ? " preview" : ""}`} aria-current={active ? "page" : undefined}
                aria-label={channel.mentionCount > 0 ? `${channel.name}, ${channel.mentionCount} ${channel.mentionCount === 1 ? "mention" : "mentions"}` : channel.unread ? `${channel.name}, unread` : channel.preview ? `${channel.name}, previewing` : undefined}
                title={channel.preview ? "You are previewing this channel" : undefined}
                onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); onOpen(channel); }}>
                <Icon aria-hidden="true" />
                <span className="msg-channel-name">{channel.name}</span>
                {channel.mentionCount > 0 && <span className="msg-mention-badge" aria-hidden="true">{countLabel(channel.mentionCount)}</span>}
              </a>
            </li>;
          })}
        </ul>}
    {ready && (onNewMessage || dms.length > 0) && <>
      <div className="msg-channels-head msg-dms-head">
        <h2 className="msg-section-label">Direct messages</h2>
        {onNewMessage && <button type="button" className="msg-icon-button msg-create" aria-label="New message" title="New message" onClick={onNewMessage}><Plus /></button>}
      </div>
      {dms.length ? <ul className="msg-channel-rows msg-dm-rows">
        {dms.map((row) => {
          const summary = row.summary!;
          const active = row.id === activeId;
          const title = conversationTitle(summary, me);
          return <li key={row.id} className="msg-dm-item">
            <a href={row.href} className={`msg-channel-row msg-dm-row${active ? " active" : ""}${row.unread ? " unread" : ""}`} aria-current={active ? "page" : undefined}
              aria-label={row.mentionCount > 0 ? `${title}, ${row.mentionCount} unread` : row.unread ? `${title}, unread` : title} title={title}
              onClick={(event) => { if (!plainClick(event)) return; event.preventDefault(); onOpen(row); }}>
              <DmAvatar people={summary.people} me={me} />
              <span className="msg-channel-name">{title}</span>
              {row.mentionCount > 0 && <span className="msg-mention-badge" aria-hidden="true">{countLabel(row.mentionCount)}</span>}
            </a>
            {onHide && <button type="button" className="msg-dm-close" aria-label={`Close conversation with ${title}`} title="Close conversation" onClick={() => onHide(summary)}><X /></button>}
          </li>;
        })}
      </ul> : <button type="button" className="msg-browse-button msg-new-message" onClick={onNewMessage}><SquarePen aria-hidden="true" />New message</button>}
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
    return <span className={`msg-dm-avatar msg-dm-avatar-${size}`} aria-hidden="true"><Avatar name={person?.name ?? "?"} url={person?.avatarUrl ?? null} className="msg-avatar" /></span>;
  }
  if (size === "intro") return <span className="msg-dm-avatar msg-dm-avatar-intro msg-dm-pile" aria-hidden="true">
    {shown.slice(0, 4).map((person) => <Avatar key={person.id} name={person.name} url={person.avatarUrl} className="msg-avatar" />)}
    {shown.length > 4 && <span className="msg-avatar msg-dm-more">+{shown.length - 4}</span>}
  </span>;
  return <span className={`msg-dm-avatar msg-dm-avatar-${size} msg-dm-group`} aria-hidden="true">{shown.length}</span>;
}

export { isDmKind };
