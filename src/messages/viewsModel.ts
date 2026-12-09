import type { ChannelSummary, FollowedThread, MessageView } from "../../shared/messages";
import { isDmKind } from "../../shared/messages";
import { timeLabel } from "./timelineModel";

// ---------------------------------------------------------------- MSG-E fixes: live copies in the views

/** When a copy of a message was last changed, as far as it says (`updatedAt`, else `editedAt`, else `createdAt`). */
const stampOf = (message: Pick<MessageView, "updatedAt" | "editedAt" | "createdAt">) => message.updatedAt ?? message.editedAt ?? message.createdAt;
/** An agent's reply that finished (or a deleted message) is past any copy still "Thinking…" with the same stamp. */
const settled = (message: Pick<MessageView, "agent" | "deleted">) => message.deleted ? 2 : message.agent && message.agent.state !== "running" ? 1 : 0;

/**
 * MSG-E fixes (B3): of a frame's live copy and the view's loaded one, the newer (by `updatedAt ??
 * editedAt ?? createdAt`; a tie goes to the more settled one, then to the live copy), so a stale frame
 * never overrides a fresher refetch.
 */
export function fresherCopy(live: MessageView | null | undefined, loaded: MessageView): MessageView {
  if (!live || live.id !== loaded.id) return loaded;
  const left = stampOf(live);
  const right = stampOf(loaded);
  if (left !== right) return left > right ? live : loaded;
  return settled(loaded) > settled(live) ? loaded : live;
}

/**
 * MSG-E fixes (C): a Threads card's latest replies with the replies frames brought since it loaded
 * (`arrived`: the thread's live copies), newest last, as many as the card shows (at least one).
 */
export function cardReplies(latest: readonly MessageView[], arrived: readonly MessageView[], shown: number): MessageView[] {
  const known = new Set(latest.map((reply) => reply.id));
  const fresh = arrived.filter((reply) => !known.has(reply.id) && !reply.deleted);
  if (!fresh.length) return [...latest];
  return [...latest, ...fresh].sort((left, right) => left.seq - right.seq).slice(-Math.max(1, shown));
}

/** The live copies of one thread's replies, as a stable key (ids by seq) a view can subscribe to. */
export function threadLiveKey(live: Readonly<Record<string, MessageView>> | undefined, rootId: string): string {
  if (!live) return "";
  return Object.values(live).filter((message) => message.threadRootId === rootId).sort((left, right) => left.seq - right.seq).map((message) => message.id).join(" ");
}

/**
 * The Threads, Mentions and Search views (docs/plan/MESSAGES.md §7.5, §7.6, D1540, D1541). Pure: paging
 * merges, the list rows' counts, the search filters' options, and the short times the hits show.
 */

/** A page appended to what is shown (a repeated item, by key, is kept once, in its first place). */
export function appendPage<T>(list: readonly T[], page: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set(list.map(key));
  return [...list, ...page.filter((item) => { const id = key(item); if (seen.has(id)) return false; seen.add(id); return true; })];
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

/** "10:42" today, "Yesterday 10:42", "Dec 3, 10:42" this year, "Dec 3, 2025" before. */
export function whenLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  // The timeline's one time format ("6:03 AM", not "06:03"; review C).
  const time = timeLabel(iso);
  const day = (value: Date) => `${value.getFullYear()}-${value.getMonth()}-${value.getDate()}`;
  if (day(date) === day(now)) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (day(date) === day(yesterday)) return `Yesterday ${time}`;
  if (date.getFullYear() === now.getFullYear()) return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

/** The search page's conversation filter: "Any conversation", then your channels and DMs by name. */
export function conversationOptions(channels: readonly Pick<ChannelSummary, "id" | "shortId" | "kind" | "name" | "title">[], label: (channel: Pick<ChannelSummary, "kind" | "name" | "title">) => string) {
  const named = channels.map((channel) => ({ value: channel.shortId, label: label(channel), dm: isDmKind(channel.kind) }));
  named.sort((left, right) => Number(left.dm) - Number(right.dm) || left.label.localeCompare(right.label));
  return [{ value: "", label: "Any conversation" }, ...named.map(({ value, label: text }) => ({ value, label: text }))];
}

/**
 * A snippet cut into parts with the searched words marked (a word matches at a word's start, as the
 * server's prefix search does). Plain text in, plain text out: the caller draws `<mark>` around hits.
 */
export function highlightParts(snippet: string, query: string): Array<{ text: string; hit: boolean }> {
  const words = [...new Set(query.toLowerCase().split(/\s+/u).map((word) => word.replace(/[^\p{L}\p{N}]/gu, "")).filter((word) => word.length >= 1))].slice(0, 12);
  if (!words.length || !snippet) return [{ text: snippet, hit: false }];
  const escaped = words.sort((left, right) => right.length - left.length).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})`, "giu");
  const parts: Array<{ text: string; hit: boolean }> = [];
  let last = 0;
  for (const match of snippet.matchAll(pattern)) {
    if (match.index! > last) parts.push({ text: snippet.slice(last, match.index), hit: false });
    parts.push({ text: match[0], hit: true });
    last = match.index! + match[0].length;
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false });
  return parts.length ? parts : [{ text: snippet, hit: false }];
}

/** A search request's failure in words: a 429 says to wait, without a toast (it is shown in the page). */
export function searchProblem(code: string | null, status: number | null, retryAfter: number | null): { title: string; text: string } {
  if (code === "RATE_LIMITED" || status === 429) return { title: "Searching a little too fast", text: retryAfter ? `Wait ${retryAfter} ${retryAfter === 1 ? "second" : "seconds"}, then search again.` : "Wait a moment, then search again." };
  if (status === 404) return { title: "That conversation is not available", text: "Choose another conversation, or search them all." };
  if (status === 400) return { title: "That search could not run", text: "Try different words." };
  return { title: "Search could not load", text: "Check your connection, then try again." };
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
 * What a paged view shows (MSG-B review B2): "list" when it has items; "empty" only when it has none
 * AND nothing more to load; "next" while it has none and the next page loads by itself (a search page
 * may come back empty with more after it), up to `maxHops` pages; "stuck" when those ran out or a page
 * failed (the "Show more" row stays); "idle" before the first answer.
 */
export function pagingStep(paged: { status: "loading" | "ready" | "error"; items: readonly unknown[]; nextCursor: string | null; more: boolean; hops: number; error: string | null }, maxHops: number): "idle" | "list" | "empty" | "next" | "stuck" {
  if (paged.status !== "ready") return "idle";
  if (paged.items.length) return "list";
  if (paged.nextCursor === null) return "empty";
  if (paged.error && !paged.more) return "stuck";
  return paged.more || paged.hops < maxHops ? "next" : "stuck";
}
