import { db } from "../db";
import { MESSAGE_LIMITS, type SearchHit, type SearchPage } from "../../shared/messages";
import { isUuid, readableChannelSql } from "./access";

/**
 * Message search (docs/plan/MESSAGES.md §7.6, D1541, T775). `message_fts` holds each live message's
 * plain-text fallback, written in the message's own transaction (post, edit) and removed with it
 * (delete; a hard delete also through migration 173's trigger). A search sees exactly what the person
 * can read: the access predicate is inside the FTS query, before LIMIT, so an unreadable row is never
 * returned, counted or paged over. User text never reaches MATCH as syntax: each word becomes a quoted
 * prefix term (`"word"*`), as the other module searches do.
 */

/** Indexes (or re-indexes) a message's text; call inside the write's transaction. */
export function indexMessage(messageId: string, text: string) {
  db.query("DELETE FROM message_fts WHERE message_id = ?").run(messageId);
  if (text.trim()) db.query("INSERT INTO message_fts (message_id, body) VALUES (?, ?)").run(messageId, text);
}

/** Drops a message from the index (a tombstone keeps its row, so the trigger does not fire). */
export const unindexMessage = (messageId: string) => { db.query("DELETE FROM message_fts WHERE message_id = ?").run(messageId); };

/** A user's query as FTS terms: up to 8 words, each a quoted prefix (no operators, columns or NEAR from users). */
export function matchQuery(q: string): string {
  return q.trim().split(/\s+/).map((word) => word.replace(/"/g, "")).filter(Boolean).slice(0, 8).map((word) => `"${word}"*`).join(" ");
}

export type SearchRow = { id: string; seq: number; channel_id: string; snippet: string };

/**
 * Hits newest first (keyset on the global `seq`). `scope` narrows to the rows a caller may see:
 * `readable` (people: channels they are in plus public ones they may browse) or `member` (keys: their
 * owner's member conversations, optionally ∩ granted ids; DMs only when named).
 */
export function searchRows(input: {
  userId: string; q: string; channelId?: string | null; fromUserId?: string | null; before?: number | null; limit: number;
  extraSql?: string; extraParams?: Record<string, string | number | null>;
}): { rows: SearchRow[]; hasMore: boolean } {
  const match = matchQuery(input.q);
  if (!match) return { rows: [], hasMore: false };
  const limit = Math.max(1, Math.min(input.limit, MESSAGE_LIMITS.searchMax));
  const rows = db.query(`SELECT m.id, m.seq, m.channel_id, snippet(message_fts, 1, '', '', '…', 12) AS snippet
    FROM message_fts f JOIN messages m ON m.id = f.message_id JOIN channels c ON c.id = m.channel_id
    WHERE message_fts MATCH $match AND m.deleted_at IS NULL AND m.author_kind = 'user' AND ${readableChannelSql("c")}
      AND ($channelId IS NULL OR c.id = $channelId) AND ($fromUserId IS NULL OR m.author_user_id = $fromUserId)
      AND ($before IS NULL OR m.seq < $before) ${input.extraSql ?? ""}
    ORDER BY m.seq DESC LIMIT $limit`).all({
      match, userId: input.userId, channelId: input.channelId ?? null, fromUserId: input.fromUserId && isUuid(input.fromUserId) ? input.fromUserId.toLowerCase() : input.fromUserId ? "-" : null,
      before: input.before ?? null, limit: limit + 1, ...(input.extraParams ?? {})
    }) as SearchRow[];
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

/** 20 searches per 10 seconds per person (T775). Returns Retry-After seconds, or 0. */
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
