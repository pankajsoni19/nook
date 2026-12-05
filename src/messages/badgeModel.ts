import type { ChannelSummary, UnreadCounts } from "../../shared/messages";
import type { SidebarBadge } from "../workspaceModules/types";

/**
 * The Messages row's sidebar badge (D1536). Pure. A yellow count for what is addressed to you (unread
 * mentions; unread DM messages join it when DMs ship), else a dot when any channel has unread
 * messages, else nothing. The counts come from the live store inside Messages and from
 * `GET /api/messages/unread` elsewhere.
 */

/** Your counts from the channel list (what the server sums for the unread endpoint). */
export function unreadCountsOf(channels: readonly Pick<ChannelSummary, "unread" | "mentionCount">[]): UnreadCounts {
  let unreadChannels = 0;
  let mentions = 0;
  for (const channel of channels) {
    if (channel.unread) unreadChannels += 1;
    mentions += Math.max(0, channel.mentionCount || 0);
  }
  return { unreadChannels, mentions };
}

export function messagesBadge(counts: UnreadCounts | null): SidebarBadge | null {
  if (!counts) return null;
  if (counts.mentions > 0) {
    const amount = counts.mentions >= 100 ? "100 or more" : String(counts.mentions);
    return { kind: "count", count: counts.mentions, label: `${amount} ${counts.mentions === 1 ? "mention" : "mentions"}` };
  }
  if (counts.unreadChannels > 0) return { kind: "dot", label: "unread messages" };
  return null;
}

/** Two counts the same (a poll or a store change that changed nothing keeps the badge as it is). */
export const sameCounts = (left: UnreadCounts | null, right: UnreadCounts | null) =>
  left === right || Boolean(left && right && left.unreadChannels === right.unreadChannels && left.mentions === right.mentions);
