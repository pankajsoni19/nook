import { db } from "../db";
import { MESSAGE_LIMITS, type SearchHit, type SearchPage } from "../../shared/messages";
import { isUuid, readableChannelSql } from "./access";

/**
 * Message search (docs/plan/MESSAGES.md §7.6, D1541, T775). `message_fts` holds each live message's
 * plain-text fallback under rowid = the message's `seq`, written in the message's own transaction (post,
 * edit) and removed with it (delete; a hard delete also through migration 173's trigger), so every write
 * touches one row by rowid. A search sees exactly what the person can read: the access predicate is
 * inside the FTS query, before LIMIT, so an unreadable row is never returned, counted or paged over.
 *
 * Cost (T775): user text never reaches MATCH as syntax, and a query never makes the single SQLite thread
 * walk the whole index. Words are the tokenizer's own (letters, digits, marks), at most 8; a word of one
 * character is ignored, two characters match that exact word, three or more are a prefix served by the
 * `prefix='2 3'` index. Hits are read newest first by rowid (no sort of every match), and at most
 * `SEARCH_CANDIDATES` matches are checked per page: when those run out before the page fills, the page
 * ends early with a cursor to continue below them.
 */

/** Matches one page looks at, at most (newest first); the next page continues below them. */
export const SEARCH_CANDIDATES = 2_000;

/** Drops a message from the index (a tombstone keeps its row, so the trigger does not fire). */
export const unindexMessage = (seq: number) => { db.query("DELETE FROM message_fts WHERE rowid = ?").run(seq); };

/** Indexes (or re-indexes) a message's text; call inside the write's transaction. `fresh`: a new post (nothing to replace). */
export function indexMessage(seq: number, text: string, fresh = false) {
  if (!fresh) unindexMessage(seq);
  if (text.trim()) db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)").run(seq, text);
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const NOT_WORD = /[^\p{L}\p{N}\p{M}]+/u;

/**
 * A user's query as FTS terms: control characters dropped, split into words the way the tokenizer does,
 * one-character words ignored, at most 8 distinct words, each quoted (no operators, columns or NEAR from
 * users): `"ab"` for two characters, `"abc"*` for three or more. "" when no word is left (no hits).
 */
export function matchQuery(q: string): string {
  const words: string[] = [];
  const seen = new Set<string>();
  for (const word of q.replace(CONTROL, " ").split(NOT_WORD)) {
    const length = [...word].length;
    const key = word.toLowerCase();
    if (length < 2 || seen.has(key)) continue;
    seen.add(key);
    words.push(length === 2 ? `"${word}"` : `"${word}"*`);
    if (words.length === 8) break;
  }
  return words.join(" ");
}

export type SearchRow = { id: string; seq: number; channel_id: string; snippet: string };

/**
 * Hits newest first (keyset on the global `seq`). `extraSql` narrows further (keys: their owner's member
 * conversations ∩ the grant). `next`: the `before` cursor of the next page, or null at the end; a page
 * can hold fewer than `limit` hits and still have a next one (its candidates ran out first).
 */
export function searchRows(input: {
  userId: string; q: string; channelId?: string | null; fromUserId?: string | null; before?: number | null; limit: number;
  extraSql?: string; extraParams?: Record<string, string | number | null>;
}): { rows: SearchRow[]; hasMore: boolean; next: number | null } {
  const match = matchQuery(input.q);
  if (!match) return { rows: [], hasMore: false, next: null };
  const limit = Math.max(1, Math.min(input.limit, MESSAGE_LIMITS.searchMax));
  const before = input.before ?? null;
  // The oldest of the next SEARCH_CANDIDATES matches (null when fewer remain): this page looks no further.
  const floor = (db.query(`SELECT rowid AS seq FROM message_fts WHERE message_fts MATCH $match AND ($before IS NULL OR rowid < $before)
    ORDER BY rowid DESC LIMIT 1 OFFSET ${SEARCH_CANDIDATES - 1}`).get({ match, before }) as { seq: number } | null)?.seq ?? null;
  const rows = db.query(`SELECT m.id, m.seq, m.channel_id, snippet(message_fts, 0, '', '', '…', 12) AS snippet
    FROM message_fts JOIN messages m ON m.seq = message_fts.rowid JOIN channels c ON c.id = m.channel_id
    WHERE message_fts MATCH $match AND ($before IS NULL OR message_fts.rowid < $before) AND ($floor IS NULL OR message_fts.rowid >= $floor)
      AND m.deleted_at IS NULL AND m.author_kind = 'user' AND ${readableChannelSql("c")}
      AND ($channelId IS NULL OR c.id = $channelId) AND ($fromUserId IS NULL OR m.author_user_id = $fromUserId) ${input.extraSql ?? ""}
    ORDER BY message_fts.rowid DESC LIMIT $limit`).all({
      match, userId: input.userId, channelId: input.channelId ?? null, fromUserId: input.fromUserId && isUuid(input.fromUserId) ? input.fromUserId.toLowerCase() : input.fromUserId ? "-" : null,
      before, floor, limit: limit + 1, ...(input.extraParams ?? {})
    }) as SearchRow[];
  const page = rows.slice(0, limit);
  if (rows.length > limit) return { rows: page, hasMore: true, next: page.at(-1)!.seq };
  // The page did not fill: more may lie below the candidates looked at (continue from the floor).
  return floor === null ? { rows: page, hasMore: false, next: null } : { rows: page, hasMore: true, next: floor };
}

/** 20 searches per 10 seconds per person (T775): the search page, ⌘K's `messages` scope and `search_messages`. Returns Retry-After seconds, or 0. */
const windows = new Map<string, number[]>();
export function searchRetryAfter(userId: string, time = Date.now()) {
  const since = time - MESSAGE_LIMITS.searchWindowMs;
  if (windows.size > 2000) for (const [key, stamps] of windows) if ((stamps.at(-1) ?? 0) <= since) windows.delete(key);
  const stamps = (windows.get(userId) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= MESSAGE_LIMITS.searchPerWindow) {
    windows.set(userId, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + MESSAGE_LIMITS.searchWindowMs - time) / 1000));
  }
  stamps.push(time);
  windows.set(userId, stamps);
  return 0;
}
/** Tests only. */
export const resetMessageSearchLimit = () => { windows.clear(); };

export type { SearchHit, SearchPage };
