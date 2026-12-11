import type { ChannelSummary, MessageView } from "../../shared/messages";
import { isDmKind } from "../../shared/messages";
import { timeLabel } from "./timelineModel";
import { fileKindOf, type FileKind } from "../../shared/fileKinds";

/**
 * The Threads, Mentions and Search pages (docs/plan/MESSAGES.md §7.5, §7.6, D1540, D1541). Pure: paging
 * merges, live copies on the cards, the search filters' options, and the short times the hits show.
 * MSG-F (the chunk budget, D1594): split from viewsModel.ts, so only the views' chunk (and the Pins pane
 * and Integrations, which show `whenLabel`) carries it; the Messages chunk keeps the list rows' counts.
 */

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

/** A page appended to what is shown (a repeated item, by key, is kept once, in its first place). */
export function appendPage<T>(list: readonly T[], page: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set(list.map(key));
  return [...list, ...page.filter((item) => { const id = key(item); if (seen.has(id)) return false; seen.add(id); return true; })];
}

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

/**
 * MSG-F: a pinned message's body in the Pins pane, clamped at 9em. Measured on the clamped box: it is long
 * when its content is taller than the box (a pixel of rounding is not). Long, it ends in a fade with
 * "Show more"; opened, "Show less" stays (the opened box is no longer clamped, so it is not measured
 * again; no measure: what was last known). Short: neither, and nothing is hidden.
 */
export function pinClamp(measured: { scrollHeight: number; clientHeight: number } | null, expanded: boolean, wasLong: boolean): { long: boolean; clamped: boolean } {
  const long = expanded || measured === null ? wasLong : measured.scrollHeight > measured.clientHeight + 1;
  return { long, clamped: long && !expanded };
}

/**
 * MSG-F (T812): a Threads card offers a reply box only in a conversation of yours (your list holds the ones
 * you are in and that are not archived: you may post there). Otherwise only "View thread"; and a reply sent
 * after you left meanwhile is refused by the server, shown as the card's "Not sent" line.
 * Review F (L4): the conversation's own can-post rule, as the server gives `you.canPost` (live, and a
 * member: every listed conversation is a membership, D338 lets viewers and guests post there).
 */
export const quickReplyOpen = (channel: { id: string }, listed: readonly { id: string; archivedAt?: string | null }[]) =>
  listed.some((item) => item.id === channel.id && !item.archivedAt);

/** A quick reply's keys: Enter sends (not while composing, not with Shift: a new line), Escape leaves the box. */
export function quickReplyKey(event: { key: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; isComposing: boolean }): "send" | "blur" | null {
  if (event.isComposing) return null;
  if (event.key === "Escape") return "blur";
  if (event.key === "Enter" && !event.shiftKey && !event.altKey) return "send";
  return null;
}

/**
 * The card's "N new" after a quick reply: replying reads the thread (the server moves your read position to
 * your reply), so once one of the card's own sends is back, nothing on it is new.
 */
export const cardUnread = (unread: number, replies: readonly { clientId?: string | null }[], sent: ReadonlySet<string>) =>
  replies.some((reply) => reply.clientId && sent.has(reply.clientId)) ? 0 : unread;

// ---------------------------------------------------------------- MSG-J: files on Threads cards and Mentions rows (T815)

/**
 * The compact files line of a brief row: the first file's kind and label (`name`), the "+N more" apart
 * (`more`, null for one file; MSG-J review D1621: drawn in its own span, so a long or bidi name never
 * hides or reorders it), how many in all, and every label (its title).
 */
export type BriefFiles = { kind: FileKind; name: string; more: string | null; count: number; title: string };

/** "+N more" for a line that names one file of `count` (null for one). */
export const moreFilesText = (count: number) => count > 1 ? `+${count - 1} more` : null;

/**
 * MSG-J (T815, D1620): a Threads card's or a mention row's files, from the same per-viewer view the
 * timeline draws: the message's own files (a removed one is "File removed", with no name, as the view
 * carries none), then a forward's files that did not travel ("File not shared"; the line names no such
 * file). Null when there are none or the message was deleted.
 */
export function briefFiles(message: Pick<MessageView, "files" | "forward" | "deleted">): BriefFiles | null {
  if (message.deleted) return null;
  const entries = [
    ...(message.files ?? []).map((file) => file.removed || !file.name ? { label: "File removed", kind: "other" as FileKind } : { label: file.name, kind: fileKindOf(file.mime, file.name) }),
    ...(message.forward?.files ?? []).map(() => ({ label: "File not shared", kind: "other" as FileKind }))
  ];
  const first = entries[0];
  if (!first) return null;
  return { kind: first.kind, name: first.label, more: moreFilesText(entries.length), count: entries.length, title: entries.map((entry) => entry.label).join(", ") };
}
