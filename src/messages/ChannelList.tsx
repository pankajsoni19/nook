import { memo } from "react";
import { Compass, Hash, Lock, Plus } from "lucide-react";
import type { ChannelSummary } from "../../shared/messages";
import { EmptyState } from "../ui/EmptyState";

/**
 * The channel column (docs/plan/MESSAGES.md §5.6 "Channel list", D1516): "Browse channels", the
 * "Channels" label with its +, and your channels as links (`#` or a lock), unread ones bold and bright,
 * the open one in the app's active colours. 30 px rows on a computer, 44 px on a phone.
 */

/** A public channel open for a preview (not one of yours): a temporary row while it is open (Slack). */
export type PreviewChannel = Pick<ChannelSummary, "id" | "shortId" | "kind" | "name" | "href">;

type Row = PreviewChannel & { unread: boolean; mentionCount: number; preview: boolean; summary: ChannelSummary | null };

/** Your channels, plus the previewed one in its place by name (it never duplicates one of yours). */
export function listRows(channels: readonly ChannelSummary[], preview: PreviewChannel | null): Row[] {
  const rows: Row[] = channels.map((channel) => ({ ...channel, preview: false, summary: channel }));
  if (preview && !channels.some((item) => item.id === preview.id)) {
    rows.push({ id: preview.id, shortId: preview.shortId, kind: preview.kind, name: preview.name, href: preview.href, unread: false, mentionCount: 0, preview: true, summary: null });
    rows.sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id));
  }
  return rows;
}

type ChannelListProps = {
  channels: readonly ChannelSummary[];
  /** The public channel being previewed, shown as a temporary row (null when none). */
  preview?: PreviewChannel | null;
  activeId: string | null;
  ready: boolean;
  /** Your list could not load (the page says why). */
  failed?: boolean;
  canBrowse: boolean;
  canCreate: boolean;
  /** The empty list offers Create or Browse (not when the page beside it already does: a computer at /messages). */
  emptyAction?: boolean;
  onOpen: (channel: PreviewChannel) => void;
  onBrowse: () => void;
  onCreate: () => void;
};

export const ChannelList = memo(function ChannelList({ channels, preview = null, activeId, ready, failed = false, canBrowse, canCreate, emptyAction = true, onOpen, onBrowse, onCreate }: ChannelListProps) {
  const rows = listRows(channels, preview);
  return <nav className="msg-channels" aria-label="Channels">
    {canBrowse && <button type="button" className="msg-browse-button" onClick={onBrowse}><Compass aria-hidden="true" />Browse channels</button>}
    <div className="msg-channels-head">
      <h2 className="msg-section-label">Channels</h2>
      {canCreate && <button type="button" className="msg-icon-button msg-create" aria-label="Create a channel" title="Create a channel" onClick={onCreate}><Plus /></button>}
    </div>
    {failed && !ready ? <p className="msg-muted msg-list-note">Your channels could not load.</p>
      : !ready ? <ul className="msg-channel-rows" aria-hidden="true">{[64, 48, 72].map((width) => <li key={width} className="msg-channel-skeleton"><span style={{ width: `${width}%` }} /></li>)}</ul>
      : rows.length === 0 ? (emptyAction ? <EmptyState compact as="h3" icon={Hash} title="No channels yet"
        action={canCreate ? { label: "Create channel", icon: Plus, onClick: onCreate } : canBrowse ? { label: "Browse channels", icon: Compass, onClick: onBrowse } : undefined}>
        {canCreate ? "Start one for a team or a topic." : canBrowse ? "Join a public channel to start." : "Someone has to add you to a channel."}
      </EmptyState>
        // The page beside it already says what to do (a computer at /messages): one quiet line, not a second empty state.
        : <p className="msg-muted msg-list-note">No channels yet.</p>)
        : <ul className="msg-channel-rows">
          {rows.map((channel) => {
            const Icon = channel.kind === "private" ? Lock : Hash;
            const active = channel.id === activeId;
            return <li key={channel.id}>
              <a href={channel.href} className={`msg-channel-row${active ? " active" : ""}${channel.unread ? " unread" : ""}${channel.preview ? " preview" : ""}`} aria-current={active ? "page" : undefined}
                aria-label={channel.unread ? `${channel.name}, unread` : channel.preview ? `${channel.name}, previewing` : undefined} title={channel.preview ? "You are previewing this channel" : undefined}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  onOpen(channel);
                }}>
                <Icon aria-hidden="true" />
                <span className="msg-channel-name">{channel.name}</span>
                {channel.mentionCount > 0 && <span className="msg-mention-badge" aria-hidden="true">{channel.mentionCount > 99 ? "99+" : channel.mentionCount}</span>}
              </a>
            </li>;
          })}
        </ul>}
  </nav>;
});
