import type { ChannelSummary, FollowedThread, MessageView } from "../../shared/messages";
import { isDmKind } from "../../shared/messages";

/**
 * The list's rows for the Threads and Mentions views (docs/plan/MESSAGES.md §7.5, D1540) and the thread
 * pane's read rule: what the Messages chunk needs. The pages' own logic is in viewsPageModel.ts (MSG-F).
 */

/** The live copies of one thread's replies, as a stable key (ids by seq) a view can subscribe to. */
export function threadLiveKey(live: Readonly<Record<string, MessageView>> | undefined, rootId: string): string {
  if (!live) return "";
  return Object.values(live).filter((message) => message.threadRootId === rootId).sort((left, right) => left.seq - right.seq).map((message) => message.id).join(" ");
}

/** Unread mentions outside DMs (the Mentions row's count; a DM's messages all count, so they live on the DM's own row). */
export const mentionsRowCount = (channels: readonly Pick<ChannelSummary, "kind" | "mentionCount">[]) =>
  channels.reduce((sum, channel) => sum + (isDmKind(channel.kind) ? 0 : Math.max(0, channel.mentionCount || 0)), 0);

/**
 * Your followed threads with unread replies (the Threads row's count): what the first Threads page said,
 * then kept live from every root seen since (a stream frame, a follow, a thread read).
 */
export function threadBadgesFrom(threads: readonly FollowedThread[]): Record<string, number> {
  return Object.fromEntries(threads.map((thread) => [thread.root.id, thread.unread]));
}

/** A root seen anywhere updates its thread's entry: unread while followed, else gone. */
export function trackThreadBadge(badges: Record<string, number>, root: Pick<MessageView, "id" | "following" | "threadUnread" | "threadRootId">): Record<string, number> {
  if (root.threadRootId !== null || root.following === null || root.following === undefined) return badges;
  const unread = root.following ? Math.max(0, root.threadUnread ?? 0) : 0;
  if ((badges[root.id] ?? 0) === unread) return badges;
  const next = { ...badges };
  if (unread > 0) next[root.id] = unread;
  else delete next[root.id];
  return next;
}

export const threadsRowCount = (badges: Record<string, number>) => Object.values(badges).filter((value) => value > 0).length;

/**
 * Whether an open thread is due to be marked read (D1540, MSG-B review B3): a followed thread with
 * unread replies; a thread you do not follow when its conversation still counts mentions for you (a
 * mention in a reply is counted against your thread read position, which the client is not sent) and
 * it has replies newer than what this tab last marked. The server keeps a non-follower's position too.
 */
export function threadReadDue(input: { following: boolean | null; threadUnread: number | null; mentionCount: number; lastSeq: number | null; marked: number | null }): boolean {
  if (input.lastSeq === null) return false;
  if (input.following) return (input.threadUnread ?? 0) > 0;
  return input.mentionCount > 0 && input.lastSeq > (input.marked ?? 0);
}
