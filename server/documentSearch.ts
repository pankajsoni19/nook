import { Database } from "bun:sqlite";
import { db, now, type DocumentRow } from "./db";
import { buildFtsQuery, cleanIndexText, HIT_END, HIT_START, toSegments, type Segment } from "./search";
import { readableDocumentPredicate } from "./documentAccess";
import { NO_FILTER, type SqlFilter } from "./keyResources";
import { PDF_TEXT_LIMITS, PdfTextError } from "./pdfText";
import { StorageUnavailableError } from "./objectStore";
import { logger } from "./log";

const slog = logger("search");

/**
 * The Files full-text index (lane FTS, migration 060): the name and text of every Files document
 * except whiteboards (they have their own index, D204).
 *
 * - **What is indexed.** The name always. The body only for text files of at most 1 MiB (the
 *   `read_document_text` limit), read exactly as that tool reads them (integrity and UTF-8 checks),
 *   so local and S3 storage index the same, and for PDFs of at most `PDF_TEXT_LIMITS.maxBytes`
 *   (lane FILES, D496): their text layer, read in the PDF worker (server/pdfText.ts) with its page
 *   and time caps. The body is capped at `DOCUMENT_INDEX_LIMITS.bodyBytes`.
 * - **Sync.** Files content never changes after upload, so a row is current while its
 *   `source_sha256` equals the document's `sha256`. Upload queues the indexer; rename rewrites the
 *   title in its own transaction; Bin and restore change nothing (queries filter binned documents);
 *   a purge cascades the row and a trigger the FTS row.
 * - **The indexer** is one background loop: batches of stale documents, newest first, at most
 *   `batchDocs` documents and `batchBytes` read per batch, a pause between batches. It never blocks
 *   boot. A file whose read hits storage trouble waits `retryMs` while the others go on; three in a
 *   row stop the loop until then (the store is down). A file that is not UTF-8 text or fails its
 *   integrity check is indexed by name only (`unreadable`).
 * - **Backfill.** After migration 060 every existing document is stale, so the first pass after boot
 *   is the backfill. A PDF row from before D496 (`body_state = 'none'` for a PDF within the size cap)
 *   is stale too, so the same pass backfills PDF text with no migration; a PDF the worker cannot
 *   read (a password, a broken file, the time cap) becomes `unreadable` and is not retried. `documentIndexReady()` turns true once a pass finds nothing stale; until then
 *   "Pick from Nook" keeps its bounded scan (server/reports/nookFileSearch.ts).
 * - **Logs** say counts, never names or text.
 */
export const DOCUMENT_INDEX_LIMITS = { bodyBytes: 256 * 1024, batchDocs: 50, batchBytes: 8 * 1024 * 1024, pauseMs: 25, retryMs: 60_000, textMaxBytes: 1024 * 1024 };

/** How the indexer reads a document's text (tests swap it to simulate storage trouble). */
export const documentIndexDeps = {
  async readText(document: DocumentRow): Promise<string> {
    // Loaded when used: mcpTools imports most of the server.
    const { readDocumentText } = await import("./mcpTools");
    return readDocumentText(document);
  },
  async readPdfText(document: DocumentRow): Promise<string> {
    const { readDocumentPdfText } = await import("./mcpTools");
    return (await readDocumentPdfText(document, DOCUMENT_INDEX_LIMITS.bodyBytes)).text;
  }
};

const notWhiteboard = "NOT EXISTS (SELECT 1 FROM whiteboards wb WHERE wb.document_id = d.id)";

const staleQuery = db.query(`
  SELECT d.* FROM documents d LEFT JOIN document_search s ON s.document_id = d.id
  WHERE d.purpose = 'file' AND d.purge_started_at IS NULL AND ${notWhiteboard}
    AND (s.id IS NULL OR s.source_sha256 <> d.sha256
      OR (s.body_state = 'none' AND d.preview_kind = 'pdf' AND d.size_bytes <= ?))
  ORDER BY d.updated_at DESC, d.id DESC LIMIT ?`);
const currentSha = db.query("SELECT sha256, name FROM documents WHERE id = ? AND purge_started_at IS NULL");
const deleteMapping = db.query("DELETE FROM document_search WHERE document_id = ?");
const insertMapping = db.query("INSERT INTO document_search (document_id, source_sha256, body_state, indexed_at) VALUES (?, ?, ?, ?)");
const insertFts = db.query("INSERT INTO document_fts (rowid, title, body) VALUES (?, ?, ?)");

function truncateBytes(value: string, maxBytes: number) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= maxBytes) return value;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/�$/, "");
}

type BodyState = "text" | "none" | "unreadable";

/** Replaces a document's index row, unless it changed or was purged since it was read. */
function writeRow(documentId: string, sha256: string, state: BodyState, body: string) {
  return db.transaction(() => {
    const live = currentSha.get(documentId) as { sha256: string; name: string } | null;
    if (!live || live.sha256 !== sha256) return false;
    deleteMapping.run(documentId);
    const rowid = Number(insertMapping.run(documentId, sha256, state, now()).lastInsertRowid);
    insertFts.run(rowid, cleanIndexText(live.name), body);
    return true;
  })();
}

/** A rename rewrites the title. Call inside the rename transaction (a no-op until the row exists). */
export function renameDocumentIndex(documentId: string, name: string) {
  db.query("UPDATE document_fts SET title = ? WHERE rowid = (SELECT id FROM document_search WHERE document_id = ?)").run(cleanIndexText(name), documentId);
}

export type DocumentIndexPass = { indexed: number; unreadable: number; deferred: number; read: number; storageDown: boolean; more: boolean };

/** Documents whose read failed with storage trouble, and when to try them again (in memory: a restart retries at once). */
const deferred = new Map<string, number>();
/** Storage failures in a row that mean the store itself is down: the loop stops instead of trying every file. */
const STORAGE_DOWN_AFTER = 3;

/** One batch of the indexer (exported for tests). */
export async function indexDocumentsOnce(nowMs = Date.now()): Promise<DocumentIndexPass> {
  const limits = DOCUMENT_INDEX_LIMITS;
  for (const [id, at] of deferred) if (at <= nowMs) deferred.delete(id);
  const rows = (staleQuery.all(PDF_TEXT_LIMITS.maxBytes, limits.batchDocs + deferred.size + 1) as DocumentRow[]).filter((row) => !deferred.has(row.id));
  const pass: DocumentIndexPass = { indexed: 0, unreadable: 0, deferred: 0, read: 0, storageDown: false, more: rows.length > limits.batchDocs };
  let failuresInRow = 0;
  for (const row of rows.slice(0, limits.batchDocs)) {
    const pdf = row.preview_kind === "pdf" && row.size_bytes <= PDF_TEXT_LIMITS.maxBytes;
    const readable = pdf || (row.preview_kind === "text" && row.size_bytes <= limits.textMaxBytes);
    if (readable && pass.read > 0 && pass.read + row.size_bytes > limits.batchBytes) { pass.more = true; break; }
    let state: BodyState = "none";
    let body = "";
    if (readable) {
      pass.read += row.size_bytes;
      try {
        const text = pdf ? await documentIndexDeps.readPdfText(row) : await documentIndexDeps.readText(row);
        body = cleanIndexText(truncateBytes(text, limits.bodyBytes));
        state = "text";
        failuresInRow = 0;
      } catch (error) {
        const code = (error as { code?: string }).code;
        // A full PDF queue (requests reading PDFs) is like storage trouble: try again later.
        const unavailable = error instanceof StorageUnavailableError || code === "STORAGE_UNAVAILABLE" || code === "RATE_LIMITED" || (error instanceof PdfTextError && error.reason === "busy");
        if (unavailable) {
          // This file waits; the others go on, unless the store looks down altogether.
          deferred.set(row.id, nowMs + limits.retryMs);
          pass.deferred += 1;
          failuresInRow += 1;
          if (failuresInRow >= STORAGE_DOWN_AFTER) { pass.storageDown = true; pass.more = true; break; }
          continue;
        }
        state = "unreadable";
        failuresInRow = 0;
      }
    }
    if (!writeRow(row.id, row.sha256, state, body)) { pass.more = true; continue; }
    if (state === "unreadable") pass.unreadable += 1;
    else pass.indexed += 1;
  }
  return pass;
}

let worker: Promise<void> | null = null;
let again = false;
let ready = false;
let retry: ReturnType<typeof setTimeout> | null = null;
let idleWaiters: Array<() => void> = [];
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function retryLater() {
  if (retry) clearTimeout(retry);
  retry = setTimeout(() => { retry = null; scheduleDocumentIndex(); }, DOCUMENT_INDEX_LIMITS.retryMs);
  retry.unref?.();
}

/** Queues the indexer: on upload, at boot (the backfill), and from the sweeper. */
export function scheduleDocumentIndex() {
  again = true;
  if (worker) return;
  if (retry) { clearTimeout(retry); retry = null; }
  worker = (async () => {
    const totals = { indexed: 0, unreadable: 0, deferred: 0, read: 0 };
    const started = performance.now();
    let down = false;
    try {
      while (again && !down) {
        again = false;
        let pass: DocumentIndexPass;
        do {
          pass = await indexDocumentsOnce();
          totals.indexed += pass.indexed;
          totals.unreadable += pass.unreadable;
          totals.deferred += pass.deferred;
          totals.read += pass.read;
          if (pass.storageDown) break;
          if (pass.more) await pause(DOCUMENT_INDEX_LIMITS.pauseMs);
        } while (pass.more);
        if (pass.storageDown) {
          slog.warn("Files search index paused: storage is unavailable");
          down = true;
          again = false;
          break;
        }
        // Everything readable is indexed; files waiting on storage are retried below.
        ready = true;
      }
    } catch (error) {
      slog.error("Files search indexing failed", error);
      again = false;
    } finally {
      worker = null;
      if (down || deferred.size > 0) retryLater();
      if (totals.indexed + totals.unreadable + totals.deferred > 20 || totals.deferred > 0 || (!ready && totals.indexed > 0)) {
        slog.info("Files search index", { ...totals, ms: Math.round(performance.now() - started) });
      }
      const waiters = idleWaiters;
      idleWaiters = [];
      for (const resolve of waiters) resolve();
    }
  })();
}

/** Resolves once the indexer is idle (tests). */
export function whenDocumentIndexIdle(): Promise<void> {
  if (!worker) return Promise.resolve();
  return new Promise((resolve) => { idleWaiters.push(resolve); });
}

/** Whether the backfill has finished once (until then "Pick from Nook" keeps its bounded scan). */
export const documentIndexReady = () => ready;

/** Test hook: back to the state right after boot. */
export function resetDocumentIndexForTests(state: { ready: boolean }) {
  ready = state.ready;
  deferred.clear();
  if (retry) { clearTimeout(retry); retry = null; }
}

export type DocumentSearchRow = {
  id: string; name: string; folder_id: string | null; mime_type: string; size_bytes: number; preview_kind: string;
  owner_id: string; owner_name: string; is_owner: 0 | 1; updated_at: string; title_marked: string; snippet_marked: string;
};
export type DocumentSearchHit = {
  id: string; name: string; title: Segment[]; snippet: Segment[]; folder_id: string | null; mime_type: string; size_bytes: number;
  owner_name: string; is_owner: 0 | 1; updated_at: string;
};

const SNIPPET_TOKENS = 16;
/**
 * `readable` (D512) keeps the files `read_document_text` can read as text: text files of at most 1 MiB
 * that were readable when indexed, and PDFs of at most the PDF cap whose indexed text layer is not
 * empty (a scan, a password, or a broken PDF is left out: it could only fail to read).
 *
 * The snippet is not computed here (D1701): SQLite evaluates every selected column for every row
 * that matches and passes the access check, before ORDER BY and LIMIT, and FTS5's snippet() costs
 * time quadratic in the hits in a file's text (about 0.35 s for a 105 KB file with 6,000 hits). The
 * page's snippets are built afterwards by `pageSnippets`, for the rows this query returned only.
 */
const searchSql = (readable: boolean, keyCondition = "1") => `
  SELECT d.id, d.name, d.folder_id, d.mime_type, d.size_bytes, d.preview_kind, d.owner_id, u.display_name AS owner_name,
         CASE WHEN d.owner_id = $userId THEN 1 ELSE 0 END AS is_owner, d.updated_at,
         highlight(document_fts, 0, $hitStart, $hitEnd) AS title_marked,
         document_fts.rowid AS fts_rowid
  FROM document_fts
  JOIN document_search s ON s.id = document_fts.rowid
  JOIN documents d ON d.id = s.document_id AND d.purpose = 'file' AND d.purge_started_at IS NULL AND d.sha256 = s.source_sha256
  JOIN users u ON u.id = d.owner_id
  WHERE document_fts MATCH $query AND ${readableDocumentPredicate} AND ${notWhiteboard}
    ${readable ? `AND s.body_state <> 'unreadable' AND ((d.preview_kind = 'text' AND d.size_bytes <= $maxBytes)
      OR (d.preview_kind = 'pdf' AND d.size_bytes <= $maxPdfBytes AND s.body_state = 'text' AND document_fts.body <> ''))` : ""}
    AND ($folderId IS NULL OR d.folder_id = $folderId) AND ${keyCondition}
  ORDER BY bm25(document_fts, 8.0, 1.0), d.updated_at DESC, d.id DESC
  LIMIT $limit OFFSET $offset`;
const searchQueries = { all: db.query(searchSql(false)), readable: db.query(searchSql(true)) };

/**
 * Files the caller can list in Files (the `read_document_text` access: ownership or Files sharing,
 * never a card, row, or other host link) whose name or text matches `q`, best first. The ACL is
 * part of the query, before LIMIT. `readable` keeps the files `read_document_text` can read (text files and PDFs with text).
 */
export function searchDocumentRows(userId: string, q: string, options: { limit: number; offset?: number; readable?: boolean; folderId?: string | null; keyScope?: SqlFilter }) {
  const query = buildFtsQuery(q);
  if (query === null) return { rows: [] as DocumentSearchRow[], truncated: false };
  const scope = options.keyScope ?? NO_FILTER;
  const statement = scope.sql === "1" ? (options.readable ? searchQueries.readable : searchQueries.all) : db.query(searchSql(!!options.readable, scope.sql));
  const found = statement.all({
    ...scope.params,
    userId, query, hitStart: HIT_START, hitEnd: HIT_END, limit: options.limit + 1, offset: options.offset ?? 0, folderId: options.folderId ?? null,
    ...(options.readable ? { maxBytes: DOCUMENT_INDEX_LIMITS.textMaxBytes, maxPdfBytes: PDF_TEXT_LIMITS.maxBytes } : {})
  }) as Array<Omit<DocumentSearchRow, "snippet_marked"> & { fts_rowid: number }>;
  const page = found.slice(0, options.limit);
  const snippets = pageSnippets(query, page.map((row) => row.fts_rowid));
  const rows = page.map(({ fts_rowid, ...row }, index): DocumentSearchRow => ({ ...row, snippet_marked: snippets[index]! }));
  return { rows, truncated: found.length > options.limit };
}

/**
 * Snippets for one page of hits (D1701, D1708). Only rows the ranked, access-checked query above
 * returned are read, by their index rowid: nothing here can add a row or widen access.
 *
 * FTS5's snippet() costs time quadratic in the hits in the text it is given, so it never sees more
 * than `SNIPPET_LIMITS.windowChars` characters, and the work for one snippet grows with the text's
 * length only, never with its hits:
 *
 * - **Repeated phrases are dropped first.** Phrases that FTS5 reads as the same tokens (`café Cafe
 *   cafe`) would each add every hit again; one of each is kept (`distinctPhrases`).
 * - **Short texts** (at most `windowChars`): FTS5's snippet() of the indexed row, as before D1701.
 * - **Longer texts** are cut into windows of at most `windowChars` characters, after a separator
 *   where one is near (never inside a surrogate pair), each overlapping the one before by up to
 *   `overlapChars` so a short phrase across a cut is still whole in one. The windows go into a
 *   private in-memory FTS5 table with the same tokenizer, a few at a time, and FTS5 itself picks the
 *   window: the first with every phrase of the text (those of the query that are not only in the
 *   name) within a snippet's 16 words (`NEAR`), else the first with all of them, else the best by
 *   bm25 for any of them. The snippet is FTS5's snippet() over a window of the same size centred on
 *   that window's hits, with "…" added where the window cut the text. When the text has no hit (the
 *   name matched), the start of the text. The tables are emptied in `finally`.
 *
 * A long text's snippet is chosen at the first place where the phrases come together, not from the
 * whole text's best-scoring 16 words (which also counts extra hits): a file with hits all over may
 * show another part than before. Ranking, results, titles and access are unchanged.
 */
export const SNIPPET_LIMITS = Object.freeze({ windowChars: 384, overlapChars: 64, snapChars: 80, firstWindows: 8 });

/** Test hook: runs after a long text's windows are indexed (a test throws here to check the cleanup). */
export const snippetTestHooks = { afterWindows: () => {} };

const snippetOfRow = db.query(`SELECT snippet(document_fts, 1, $hitStart, $hitEnd, '…', ${SNIPPET_TOKENS}) AS marked
  FROM document_fts WHERE document_fts MATCH $query AND document_fts.rowid = $rowid`);
const textOfRow = db.query("SELECT title, body FROM document_fts WHERE rowid = ?");
const bodyHas = db.query("SELECT 1 AS found FROM document_fts WHERE document_fts MATCH ? AND rowid = ?");

/** The tokenizer of `document_fts` (migration 060); the private tables must use the same one. */
export const DOCUMENT_FTS_TOKENIZE = "unicode61 remove_diacritics 2";
let snippetDb: Database | null = null;
function snippetIndex() {
  if (!snippetDb) {
    snippetDb = new Database(":memory:");
    snippetDb.exec(`
      CREATE VIRTUAL TABLE snippet_windows USING fts5(body, content='', tokenize='${DOCUMENT_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_shown USING fts5(body, tag, tokenize='${DOCUMENT_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_phrases USING fts5(phrase, content='', tokenize='${DOCUMENT_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_phrase_tokens USING fts5vocab(snippet_phrases, 'instance');`);
  }
  return snippetDb;
}
function emptySnippetIndex(index: Database) {
  index.run("INSERT INTO snippet_windows (snippet_windows) VALUES ('delete-all')");
  index.run("INSERT INTO snippet_phrases (snippet_phrases) VALUES ('delete-all')");
  index.run("DELETE FROM snippet_shown");
}

/** Rows left in the private tables (tests: always 0 between searches). */
export function snippetIndexRowsForTests() {
  const index = snippetIndex();
  const count = (sql: string) => (index.query(sql).get() as { n: number }).n;
  return count("SELECT COUNT(*) AS n FROM snippet_windows") + count("SELECT COUNT(*) AS n FROM snippet_shown") + count("SELECT COUNT(*) AS n FROM snippet_phrase_tokens");
}

/** The query's phrases (as `buildFtsQuery` writes them: `"w1 w2"`, maybe `*`), one per distinct token list. */
function distinctPhrases(query: string) {
  const phrases = query.match(/"[^"]*"\*?/g) ?? [];
  if (phrases.length < 2) return phrases;
  const index = snippetIndex();
  try {
    const insert = index.query("INSERT INTO snippet_phrases (rowid, phrase) VALUES (?, ?)");
    phrases.forEach((phrase, at) => insert.run(at + 1, phrase.replace(/^"|"\*?$/g, "")));
    const tokens = new Map<number, string[]>();
    for (const { doc, term } of index.query("SELECT doc, term FROM snippet_phrase_tokens ORDER BY doc, offset").all() as Array<{ doc: number; term: string }>) {
      tokens.set(doc, [...(tokens.get(doc) ?? []), term]);
    }
    const seen = new Set<string>();
    return phrases.filter((phrase, at) => {
      const key = `${(tokens.get(at + 1) ?? []).join(" ")}${phrase.endsWith("*") ? "*" : ""}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } finally {
    emptySnippetIndex(index);
  }
}

/** The phrases a short text (a name) has, by FTS5 in the private table. */
function phrasesIn(text: string, phrases: string[]) {
  const index = snippetIndex();
  try {
    index.query("INSERT INTO snippet_shown (rowid, body, tag) VALUES (1, ?, '')").run(text);
    const has = index.query("SELECT 1 AS found FROM snippet_shown WHERE snippet_shown MATCH ?");
    return new Set(phrases.filter((phrase) => has.get(`body : (${phrase})`)));
  } finally {
    emptySnippetIndex(index);
  }
}

const separator = /[\p{Z}\p{P}\p{S}\p{Cc}]/u;
const markOrLowSurrogate = /[\p{M}\uDC00-\uDFFF]/u;
/**
 * Whether `text` may be cut at `at`: the ends, or just after a separator (a space, punctuation, a
 * symbol or a control: never part of a unicode61 token), never between a surrogate pair's halves.
 */
function cutsAt(text: string, at: number) {
  if (at <= 0 || at >= text.length) return true;
  const code = text.charCodeAt(at - 1);
  if (code < 0x80) return !((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122));
  if (code >= 0xd800 && code < 0xdc00) return false;
  return separator.test(code >= 0xdc00 && code < 0xe000 ? text.slice(at - 2, at) : text[at - 1]!);
}
function firstCut(text: string, from: number, to: number) {
  for (let at = from; at <= to; at += 1) if (cutsAt(text, at)) return at;
  return -1;
}
function lastCut(text: string, from: number, to: number) {
  for (let at = to; at >= from; at -= 1) if (cutsAt(text, at)) return at;
  return -1;
}

/** The windows of a long text: [start, end) pairs, in order. Linear in the text's length. */
function* windowsOf(text: string): Generator<[number, number]> {
  const { windowChars, overlapChars, snapChars } = SNIPPET_LIMITS;
  let start = 0;
  while (start < text.length) {
    let end = text.length;
    if (start + windowChars < text.length) {
      end = lastCut(text, start + windowChars - snapChars, start + windowChars);
      if (end < 0) {
        // No separator near: cut inside the word (its piece here is longer than any query word),
        // never between a surrogate pair or before a combining mark.
        end = start + windowChars;
        while (end > start + 1 && markOrLowSurrogate.test(text[end]!)) end -= 1;
      }
    }
    yield [start, end];
    if (end === text.length) return;
    // The next window starts after a separator, up to `overlapChars` back; after a cut inside a word,
    // at the next separator (the rest of that word starts no token).
    const next = firstCut(text, Math.max(start + 1, end - overlapChars), end);
    start = next >= 0 && cutsAt(text, end) ? next : firstCut(text, end, text.length);
    if (start < 0) return;
  }
}

/** A window of at most `windowChars` around [from, to) (a window's hits), cut after separators. */
function centredWindow(text: string, from: number, to: number) {
  const size = SNIPPET_LIMITS.windowChars;
  const lo = Math.max(0, Math.min(Math.floor((from + to - size) / 2), text.length - size));
  const hi = Math.min(text.length, lo + size);
  const start = lo >= from ? from : firstCut(text, lo, from);
  const end = hi <= to ? to : lastCut(text, to, hi);
  return [start < 0 ? from : start, end < 0 ? to : end] as const;
}

const marked = (index: Database, fn: "highlight" | "snippet", query: string) => (index.query(fn === "highlight"
  ? "SELECT highlight(snippet_shown, 0, ?, ?) AS marked FROM snippet_shown WHERE snippet_shown MATCH ?"
  : `SELECT snippet(snippet_shown, 0, ?, ?, '…', ${SNIPPET_TOKENS}) AS marked FROM snippet_shown WHERE snippet_shown MATCH ?`)
  .get(HIT_START, HIT_END, query) as { marked: string } | null)?.marked ?? null;

/** FTS5's snippet() of a long text, from one window (see `SNIPPET_LIMITS`). */
function windowSnippet(text: string, phrases: string[]) {
  const index = snippetIndex();
  const show = (start: number, end: number, tag = "") => {
    index.run("DELETE FROM snippet_shown");
    index.query("INSERT INTO snippet_shown (rowid, body, tag) VALUES (1, ?, ?)").run(text.slice(start, end), tag);
  };
  try {
    const windows: Array<[number, number]> = [];
    const source = windowsOf(text);
    const insert = index.query("INSERT INTO snippet_windows (rowid, body) VALUES (?, ?)");
    const indexMore = (count: number) => index.transaction(() => {
      for (let added = 0; added < count; added += 1) {
        const next = source.next();
        if (next.done) return;
        windows.push(next.value);
        insert.run(windows.length, text.slice(next.value[0], next.value[1]));
      }
    })();
    // The first window with every phrase within a snippet's length (as snippet() prefers), else with
    // every phrase, else the best window by bm25 for any phrase. Windows are indexed a few at a time,
    // doubling: a text with an early hit is not indexed to its end.
    const firstWith = index.query("SELECT rowid FROM snippet_windows WHERE snippet_windows MATCH ? AND rowid > ? ORDER BY rowid LIMIT 1");
    const all = phrases.join(" ");
    const words = phrases.reduce((sum, phrase) => sum + phrase.split(" ").length, 0);
    let query = phrases.length > 1 ? `NEAR(${all}, ${Math.max(0, SNIPPET_TOKENS - words)})` : all;
    let chosen: { rowid: number } | null = null;
    if (phrases.length === 0) indexMore(1);
    for (let batch = SNIPPET_LIMITS.firstWindows; !chosen && phrases.length > 0; batch *= 2) {
      const before = windows.length;
      indexMore(batch);
      if (windows.length === before) break;
      chosen = firstWith.get(query, before) as { rowid: number } | null;
    }
    snippetTestHooks.afterWindows();
    if (!chosen && phrases.length > 1) chosen = firstWith.get((query = all), 0) as { rowid: number } | null;
    if (!chosen && phrases.length > 1) {
      query = phrases.join(" OR ");
      chosen = index.query("SELECT rowid FROM snippet_windows WHERE snippet_windows MATCH ? ORDER BY rank, rowid LIMIT 1").get(query) as { rowid: number } | null;
    }
    // The window is centred on the hits that chose it; the snippet marks every phrase in it.
    const inBody = `body : (${query})`;
    const marks = `body : (${query.startsWith("NEAR(") ? all : query})`;
    let [start, end] = windows[0]!;
    let result: string | null = null;
    if (chosen) {
      [start, end] = windows[chosen.rowid - 1]!;
      show(start, end);
      const hits = marked(index, "highlight", inBody) ?? "";
      const first = hits.indexOf(HIT_START);
      const last = hits.lastIndexOf(HIT_END);
      if (first >= 0 && last > first) {
        // Text offsets: the markers before a place are not part of the text.
        const markers = (hits.slice(0, last).match(/[\u0002\u0003]/g) ?? []).length;
        [start, end] = centredWindow(text, start + first, start + last - markers);
        show(start, end);
      }
      // As on a whole row, snippet() may mark nothing where a long phrase overlaps itself (`"a a a a"` in "a a a a a …").
      result = marked(index, "snippet", marks);
    }
    if (result === null) {
      // No hit in any window (only the name matched): the start of the text, as snippet() shows it.
      [start, end] = windows[0]!;
      show(start, end, "start");
      result = marked(index, "snippet", "tag : start") ?? "";
    }
    if (start > 0 && !result.startsWith("…")) result = `…${result}`;
    if (end < text.length && !result.endsWith("…")) result = `${result}…`;
    return result;
  } finally {
    emptySnippetIndex(index);
  }
}

/** The snippets of `rowids` (index rows stage 1 returned) for the FTS5 query `query`; exported for tests. */
export function pageSnippets(query: string, rowids: number[]) {
  if (rowids.length === 0) return [];
  const phrases = distinctPhrases(query);
  const distinct = phrases.join(" ");
  return rowids.map((rowid) => {
    const { title, body } = (textOfRow.get(rowid) as { title: string; body: string } | null) ?? { title: "", body: "" };
    if (body.length > SNIPPET_LIMITS.windowChars) {
      // The phrases the text has: the row matched, so a phrase not in the name is in the text; one in
      // the name is looked up in the index (only then: its lookup reads the row's hits).
      const inTitle = phrasesIn(title, phrases);
      return windowSnippet(body, phrases.filter((phrase) => !inTitle.has(phrase) || bodyHas.get(`body : (${phrase})`, rowid)));
    }
    const row = snippetOfRow.get({ query: distinct || query, rowid, hitStart: HIT_START, hitEnd: HIT_END }) as { marked: string } | null;
    return row?.marked ?? "";
  });
}

/** `GET /api/search?scope=files`: the hits with highlighted name and snippet segments (never HTML). */
export function searchDocuments(userId: string, q: string, limit: number) {
  const { rows, truncated } = searchDocumentRows(userId, q, { limit });
  const results = rows.map((row): DocumentSearchHit => ({
    id: row.id, name: row.name, title: toSegments(row.title_marked), snippet: toSegments(row.snippet_marked), folder_id: row.folder_id,
    mime_type: row.mime_type, size_bytes: row.size_bytes, owner_name: row.owner_name, is_owner: row.is_owner, updated_at: row.updated_at
  }));
  return { results, truncated };
}

/** An MCP/REST `search_documents` hit (D495): plain strings, no scores, like `search_notes`. */
export type DocumentToolHit = {
  id: string; name: string; snippet: string; matched_in: Array<"name" | "text">; folder_id: string | null; mime_type: string; size_bytes: number;
  owner_name: string; is_owner: 0 | 1; updated_at: string;
};

const plain = (marked: string) => marked.replace(/[\u0002\u0003]/g, "");

/**
 * `search_documents` (D495): the same query and access as the Files search (the Files listing access,
 * the predicate in SQL before LIMIT), narrowed to the key's chosen files and folders (`keyScope`) and
 * optionally one folder. `indexing` is true until the first backfill has finished.
 */
export function searchDocumentsForKey(userId: string, q: string, options: { folderId: string | null; limit: number; keyScope: SqlFilter }) {
  const { rows, truncated } = searchDocumentRows(userId, q, { limit: options.limit, folderId: options.folderId, keyScope: options.keyScope });
  const results = rows.map((row): DocumentToolHit => ({
    id: row.id, name: row.name, snippet: plain(row.snippet_marked),
    matched_in: [...(row.title_marked.includes(HIT_START) ? ["name" as const] : []), ...(row.snippet_marked.includes(HIT_START) ? ["text" as const] : [])],
    folder_id: row.folder_id, mime_type: row.mime_type, size_bytes: row.size_bytes, owner_name: row.owner_name, is_owner: row.is_owner, updated_at: row.updated_at
  }));
  return { results, truncated, indexing: !ready };
}
