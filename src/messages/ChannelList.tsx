import { memo } from "react";
import { Compass, Hash, Lock, Plus } from "lucide-react";
import type { ChannelSummary } from "../../shared/messages";
import { EmptyState } from "../ui/EmptyState";

/**
 * The channel column (docs/plan/MESSAGES.md §5.6 "Channel list", D1516): "Browse channels", the
 * "Channels" label with its +, and your channels as links (`#` or a lock), unread ones bold and bright,
 * the open one in the app's active colours. 30 px rows on a computer, 44 px on a phone.
 */

type ChannelListProps = {
  channels: readonly ChannelSummary[];
  activeId: string | null;
  ready: boolean;
  /** Your list could not load (the page says why). */
  failed?: boolean;
  canBrowse: boolean;
  canCreate: boolean;
  /** The empty list offers Create or Browse (not when the page beside it already does: a computer at /messages). */
  emptyAction?: boolean;
  onOpen: (channel: ChannelSummary) => void;
  onBrowse: () => void;
  onCreate: () => void;
};

export const ChannelList = memo(function ChannelList({ channels, activeId, ready, failed = false, canBrowse, canCreate, emptyAction = true, onOpen, onBrowse, onCreate }: ChannelListProps) {
  return <nav className="msg-channels" aria-label="Channels">
    {canBrowse && <button type="button" className="msg-browse-button" onClick={onBrowse}><Compass aria-hidden="true" />Browse channels</button>}
    <div className="msg-channels-head">
      <h2 className="msg-section-label">Channels</h2>
      {canCreate && <button type="button" className="msg-icon-button msg-create" aria-label="Create a channel" title="Create a channel" onClick={onCreate}><Plus /></button>}
    </div>
    {failed && !ready ? <p className="msg-muted msg-list-note">Your channels could not load.</p>
      : !ready ? <ul className="msg-channel-rows" aria-hidden="true">{[64, 48, 72].map((width) => <li key={width} className="msg-channel-skeleton"><span style={{ width: `${width}%` }} /></li>)}</ul>
      : channels.length === 0 ? <EmptyState compact as="h3" icon={Hash} title="No channels yet"
        action={!emptyAction ? undefined : canCreate ? { label: "Create channel", icon: Plus, onClick: onCreate } : canBrowse ? { label: "Browse channels", icon: Compass, onClick: onBrowse } : undefined}>
        {canCreate ? "Start one for a team or a topic." : canBrowse ? "Join a public channel to start." : "Someone has to add you to a channel."}
      </EmptyState>
        : <ul className="msg-channel-rows">
          {channels.map((channel) => {
            const Icon = channel.kind === "private" ? Lock : Hash;
            const active = channel.id === activeId;
            return <li key={channel.id}>
              <a href={channel.href} className={`msg-channel-row${active ? " active" : ""}${channel.unread ? " unread" : ""}`} aria-current={active ? "page" : undefined}
                aria-label={channel.unread ? `${channel.name}, unread` : undefined}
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
