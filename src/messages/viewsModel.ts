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
 * MSG-F: the bootstrap's exact count (`threadsUnread`: followed threads with unread replies anywhere) and,
 * for each thread this tab has learnt about since, whether that count already included it (`prior`). The
 * row's number is the server's count moved by what changed on the threads known here: a thread that
 * turned unread adds one only if it was not counted, one that was read takes one off only if it was.
 */
export type ThreadsBase = { count: number; prior: Record<string, boolean> };

/** A fresh server count: every thread known unread right now is in it (the bootstrap is newer than they are). */
export function threadsBaseFrom(count: number, badges: Record<string, number>): ThreadsBase {
  return { count: Math.max(0, Math.floor(count)), prior: Object.fromEntries(Object.entries(badges).filter(([, unread]) => unread > 0).map(([id]) => [id, true])) };
}

/** The first time a thread is learnt about: whether the server's count had it (a thread already known keeps its first answer). */
export function noteThreadPrior(base: ThreadsBase | null | undefined, badges: Record<string, number>, rootId: string, prior: boolean): ThreadsBase | null | undefined {
  if (!base || rootId in base.prior || (badges[rootId] ?? 0) > 0) return base;
  return { ...base, prior: { ...base.prior, [rootId]: prior } };
}

/**
 * MSG-G (D1608): a stream frame the server's count already has (its id at or below the bootstrap's
 * `lastEventId`: a page restored from the back-forward cache refetches the bootstrap, then the stream
 * replays what happened while it was away). Each thread the frame moved is noted as the count has it
 * now, so the frame does not move the number a second time (QA: Threads dropped by 2 at 390 after
 * Back from a thread read in another page; the fresh count had the read, the replayed read took one more).
 */
export function settleCoveredThreads(before: ThreadsBase | null | undefined, after: ThreadsBase | null | undefined, badgesBefore: Record<string, number>, badgesAfter: Record<string, number>): ThreadsBase | null | undefined {
  if (!after) return after;
  const moved = new Set<string>();
  for (const id of new Set([...Object.keys(badgesBefore), ...Object.keys(badgesAfter)])) if (((badgesBefore[id] ?? 0) > 0) !== ((badgesAfter[id] ?? 0) > 0)) moved.add(id);
  for (const id of Object.keys(after.prior)) if (!before || !(id in before.prior)) moved.add(id);
  if (!moved.size) return after;
  const prior = { ...after.prior };
  for (const id of moved) prior[id] = (badgesAfter[id] ?? 0) > 0;
  return { ...after, prior };
}

/** Threads gone from this tab (their conversation was dropped): they count no more, whether the server had them or not. */
export function forgetThreadPriors(base: ThreadsBase | null | undefined, ids: ReadonlySet<string>): ThreadsBase | null | undefined {
  if (!base || !Object.keys(base.prior).some((id) => ids.has(id))) return base;
  const prior = { ...base.prior };
  let count = base.count;
  for (const id of ids) {
    if (!(id in prior)) continue;
    if (prior[id]) count -= 1;
    delete prior[id];
  }
  return { count: Math.max(0, count), prior };
}

/**
 * The Threads row's number: without a server count, the threads known unread here (MSG-B); with one, that
 * count plus the known threads that turned unread since it was taken, minus those it had that are read
 * now. Never below the threads known unread here, never negative.
 */
export function threadsUnreadCount(badges: Record<string, number>, base: ThreadsBase | null | undefined): number {
  const known = threadsRowCount(badges);
  if (!base) return known;
  const counted = Object.values(base.prior).filter(Boolean).length;
  return Math.max(known, base.count + known - counted, 0);
}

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

/**
 * MSG-G (review L2): the highest activity mark drawn in a thread's replies (an agent's answer carries its
 * own, `agent.activitySeq`; any other reply its `seq`), sent with a thread read so the server stores no
 * more than what was on screen: an answer that finished inside the read timer stays unread. Null: none.
 */
export function threadActivityMark(replies: readonly Pick<MessageView, "seq" | "agent">[]): number | null {
  let mark: number | null = null;
  for (const reply of replies) {
    const value = Math.max(reply.seq, reply.agent?.activitySeq ?? 0);
    if (mark === null || value > mark) mark = value;
  }
  return mark;
}
