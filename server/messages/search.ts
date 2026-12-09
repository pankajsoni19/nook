import { Database } from "bun:sqlite";
import { db } from "../db";
import { SEARCH_FTS_TOKENIZE } from "../searchSnippets";
import { MESSAGE_LIMITS, type SearchHit, type SearchPage } from "../../shared/messages";
import { isUuid, readableChannelSql } from "./access";
import { NO_FILTER, operatorParams, operatorSql, type OperatorFilter } from "./operators";

/**
 * Message search (docs/plan/MESSAGES.md §7.6, D1541, T775). `message_fts` holds each live message's
 * plain-text fallback (`body`) and, since MSG-F, its files' names (`files`, T806) under rowid = the message's `seq`, written in the message's own transaction (post,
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

/**
 * Text as search shows it (MSG-B leftover, D1562): an agent card's section Markdown and any emphasis
 * markers left in a message's text projection are dropped, so snippets and ⌘K rows are plain words;
 * mentions are already `@Name`. Linear on any input: each pattern is a fixed class run.
 */
export function searchableText(text: string): string {
  return text
    .replace(/!?\[([^[\]\n]*)\]\([^()\n]*\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d{1,9}[.)])[ \t]+/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[\s(])[*_](?=\S)/gm, "$1")
    .replace(/(\S)[*_](?=[\s).,!?:;]|$)/gm, "$1");
}

/**
 * The live names of a message's files (MSG-F, T806, migration 179's `files` column): its `message`
 * attachment links whose document is not in the Bin. Migration 179's triggers keep the column current
 * when links or documents change; this is the same expression for a (re-)index of the text.
 */
const FILE_NAMES = (id: string) => `COALESCE((SELECT group_concat(fd.name, ' ') FROM attachment_links fl JOIN documents fd ON fd.id = fl.document_id
  WHERE fl.host_kind = 'message' AND fl.host_id = ${id} AND fd.deleted_at IS NULL), '')`;

/**
 * Indexes (or re-indexes) a message's text with its file names; call inside the write's transaction.
 * `fresh`: a new post (nothing to replace; its files are linked after this and added by the trigger).
 */
export function indexMessage(seq: number, text: string, fresh = false) {
  if (!fresh) unindexMessage(seq);
  const plain = searchableText(text);
  db.query(`INSERT INTO message_fts (rowid, body, files) SELECT m.seq, $body, ${FILE_NAMES("m.id")} FROM messages m
    WHERE m.seq = $seq AND ($hasText = 1 OR ${FILE_NAMES("m.id")} <> '')`).run({ seq, body: plain, hasText: plain.trim() ? 1 : 0 });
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
  /** Resolved search operators (operators.ts, D1560); with no words, the operators alone select (bounded windows below). */
  operators?: OperatorFilter;
  /** Tests only: `has:pin` through the MSG-C windowed paths (the oracle for `pinnedRows`). */
  windowedPins?: boolean;
}): { rows: SearchRow[]; hasMore: boolean; next: number | null } {
  const ops = input.operators ?? NO_FILTER;
  if (ops.nothing) return { rows: [], hasMore: false, next: null };
  const match = matchQuery(input.q);
  const hasOperators = ops !== NO_FILTER && (ops.channelId !== null || ops.authorIds !== null || ops.has.length > 0 || ops.isThread || ops.since !== null || ops.until !== null);
  if (!match && !hasOperators) return { rows: [], hasMore: false, next: null };
  const limit = Math.max(1, Math.min(input.limit, MESSAGE_LIMITS.searchMax));
  const before = input.before ?? null;
  // `in:` and the `channel=` parameter must agree; a mismatch matches nothing.
  if (ops.channelId && input.channelId && ops.channelId !== input.channelId) return { rows: [], hasMore: false, next: null };
  const channelId = ops.channelId ?? input.channelId ?? null;
  const fromUserId = input.fromUserId && isUuid(input.fromUserId) ? input.fromUserId.toLowerCase() : input.fromUserId ? "-" : null;
  const params = {
    userId: input.userId, channelId, fromUserId, before, limit: limit + 1, ...operatorParams(ops), ...(input.extraParams ?? {})
  };
  const filters = `m.deleted_at IS NULL AND m.author_kind = 'user' AND ${readableChannelSql("c")}
      AND ($channelId IS NULL OR c.id = $channelId) AND ($fromUserId IS NULL OR m.author_user_id = $fromUserId) ${operatorSql(ops)} ${input.extraSql ?? ""}`;
  // `has:pin` (MSG-F): pins are few (at most 100 a conversation), so the candidates are the pins of
  // readable conversations, never a window of messages: no page is an empty window.
  if (ops.has.includes("pin") && !input.windowedPins) return pinnedRows(match, filters, params, limit);
  if (!match) return operatorRows(ops, filters, params, channelId, limit);
  // The oldest of the next SEARCH_CANDIDATES matches (null when fewer remain): this page looks no further.
  const floor = (db.query(`SELECT rowid AS seq FROM message_fts WHERE message_fts MATCH $match AND ($before IS NULL OR rowid < $before)
    ORDER BY rowid DESC LIMIT 1 OFFSET ${SEARCH_CANDIDATES - 1}`).get({ match, before }) as { seq: number } | null)?.seq ?? null;
  const rows = db.query(`SELECT m.id, m.seq, m.channel_id, '' AS snippet
    FROM message_fts JOIN messages m ON m.seq = message_fts.rowid JOIN channels c ON c.id = m.channel_id
    WHERE message_fts MATCH $match AND ($before IS NULL OR message_fts.rowid < $before) AND ($floor IS NULL OR message_fts.rowid >= $floor)
      AND ${filters}
    ORDER BY message_fts.rowid DESC LIMIT $limit`).all({ ...params, match, floor }) as SearchRow[];
  return withSnippets(pageOf(rows, limit, floor), match);
}

const pageOf = (rows: SearchRow[], limit: number, floor: number | null) => {
  const page = rows.slice(0, limit);
  if (rows.length > limit) return { rows: page, hasMore: true, next: page.at(-1)!.seq };
  // The page did not fill: more may lie below the candidates looked at (continue from the floor).
  return floor === null ? { rows: page, hasMore: false, next: null } : { rows: page, hasMore: true, next: floor };
};

/**
 * Operators without words (D1560 under D1547's bound): the candidates are a keyset window of at most
 * SEARCH_CANDIDATES messages newest first, over one conversation (`in:`, index messages_channel_seq),
 * one author (a single `from:` person, messages_author_seq), or every message (the `seq` index); the
 * filters and the access predicate apply inside the window. A page may hold fewer hits than asked, even
 * none, with a cursor below the window.
 */
function operatorRows(ops: OperatorFilter, filters: string, params: Record<string, unknown>, channelId: string | null, limit: number) {
  const author = !channelId && ops.authorIds?.length === 1 ? ops.authorIds[0]! : null;
  const window = channelId ? "w.channel_id = $windowKey" : author ? "w.author_user_id = $windowKey" : "1";
  const windowKey = channelId ?? author;
  const floor = (db.query(`SELECT w.seq FROM messages w WHERE ${window} AND ($before IS NULL OR w.seq < $before) ORDER BY w.seq DESC LIMIT 1 OFFSET ${SEARCH_CANDIDATES - 1}`)
    .get({ windowKey, before: (params.before as number | null | undefined) ?? null }) as { seq: number } | null)?.seq ?? null;
  const scoped = channelId ? "m.channel_id = $windowKey" : author ? "m.author_user_id = $windowKey" : "1";
  const rows = db.query(`SELECT m.id, m.seq, m.channel_id, substr(m.text_fallback, 1, 400) AS snippet FROM messages m JOIN channels c ON c.id = m.channel_id
    WHERE ${scoped} AND ($before IS NULL OR m.seq < $before) AND ($floor IS NULL OR m.seq >= $floor) AND ${filters}
    ORDER BY m.seq DESC LIMIT $limit`).all({ ...params, windowKey, floor } as Record<string, string | number | null>) as SearchRow[];
  // A plain-text start of the message stands in for a snippet (no words were matched).
  for (const row of rows) row.snippet = snippetOf(row.snippet);
  return pageOf(rows, limit, floor);
}

/**
 * `has:pin` (MSG-F): starts from `message_pins` (joined to the message and its conversation, read
 * through the same filters and access predicate as every search), newest first by `seq`, keyset on
 * `before`; with words, each pinned message is checked against the index by rowid (and the snippet is
 * the index's, as for any word search). The hits are exactly those of the windowed paths, in the same
 * order; a page is short only at the end.
 *
 * Review F (M1, D1603): only the pins of conversations the person can read are ever visited. With `in:`
 * (one conversation) the pins are that conversation's, by `message_pins_recent`; otherwise the loop
 * starts from the conversations, each checked by the readable-channel rule first, and joins only a
 * readable one's pins (by the primary key's `channel_id` prefix).
 */
function pinnedRows(match: string, filters: string, params: Record<string, unknown>, limit: number) {
  // The readable conversations are materialized first: SQLite would otherwise check the rule (a
  // correlated subquery) only after joining each pin.
  const source = params.channelId
    ? "message_pins p CROSS JOIN messages m ON m.id = p.message_id CROSS JOIN channels c ON c.id = m.channel_id"
    : "readable_channels rc CROSS JOIN message_pins p ON p.channel_id = rc.id CROSS JOIN messages m ON m.id = p.message_id CROSS JOIN channels c ON c.id = m.channel_id";
  const rows = db.query(`${params.channelId ? "" : `WITH readable_channels AS MATERIALIZED (SELECT c.id FROM channels c WHERE ${readableChannelSql("c")})`}
    SELECT m.id, m.seq, m.channel_id, ${match ? "''" : "substr(m.text_fallback, 1, 400)"} AS snippet
    FROM ${source}
      ${match ? "CROSS JOIN message_fts ON message_fts.rowid = m.seq AND message_fts MATCH $match" : ""}
    WHERE p.channel_id = m.channel_id AND ${params.channelId ? "p.channel_id = $channelId AND " : ""}($before IS NULL OR m.seq < $before) AND ${filters}
    ORDER BY m.seq DESC LIMIT $limit`).all({ ...params, ...(match ? { match } : {}) } as Record<string, string | number | null>) as SearchRow[];
  if (!match) for (const row of rows) row.snippet = snippetOf(row.snippet);
  const page = pageOf(rows, limit, null);
  return match ? withSnippets(page, match) : page;
}

/**
 * Snippets after ranking (MSG-F, D1721's two stages applied to Messages, D1602): stage 1 (the ranked,
 * access-checked query above) selects no snippet, so FTS5's snippet() never runs for a row nobody will
 * see (`has:pin` sorts every matching pin before its LIMIT); stage 2 builds the page's snippets only, by
 * the rows' `seq`, in the same synchronous call. Each row's indexed text (`body`, `files`) is read by
 * rowid (no MATCH on the main index, which would merge every word a prefix starts once per row, D1722)
 * and copied into a private in-memory FTS5 table with the same tokenizer and columns, where
 * `snippet(…, -1, '', '', '…', 12)` gives the same text byte for byte (snippet() reads only that row's
 * hits; with column -1 it picks the column the same way, so a file-name hit still shows the name).
 */
let snippetDb: Database | null = null;
function snippetRow() {
  if (!snippetDb) {
    snippetDb = new Database(":memory:");
    snippetDb.exec(`CREATE VIRTUAL TABLE message_row USING fts5(body, files, tokenize='${SEARCH_FTS_TOKENIZE}')`);
  }
  return snippetDb;
}

/** The snippet of each of `seqs` for the FTS query `match` (stage 2): "" for a row no longer indexed. */
export function pageSnippets(match: string, seqs: readonly number[]): Map<number, string> {
  const snippets = new Map<number, string>();
  if (!seqs.length) return snippets;
  const index = snippetRow();
  const text = db.query("SELECT body, files FROM message_fts WHERE rowid = ?");
  const insert = index.query("INSERT INTO message_row (rowid, body, files) VALUES (1, ?, ?)");
  const snippet = index.query("SELECT snippet(message_row, -1, '', '', '…', 12) AS snippet FROM message_row WHERE message_row MATCH ?");
  for (const seq of seqs) {
    const row = text.get(seq) as { body: string | null; files: string | null } | null;
    if (!row) { snippets.set(seq, ""); continue; }
    try {
      insert.run(row.body ?? "", row.files ?? "");
      snippets.set(seq, (snippet.get(match) as { snippet: string } | null)?.snippet ?? "");
    } finally {
      index.run("DELETE FROM message_row");
    }
  }
  return snippets;
}

function withSnippets(page: { rows: SearchRow[]; hasMore: boolean; next: number | null }, match: string) {
  const snippets = pageSnippets(match, page.rows.map((row) => row.seq));
  for (const row of page.rows) row.snippet = snippets.get(row.seq) ?? "";
  return page;
}

const snippetOf = (text: string) => {
  const plain = searchableText(text).replace(/\s+/g, " ").trim();
  return plain.length > 160 ? `${plain.slice(0, 159)}…` : plain;
};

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
