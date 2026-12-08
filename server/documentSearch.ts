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
 * Snippets for one page of hits (D1701). Only rows the ranked, access-checked query above returned
 * are read, by their index rowid: nothing here can add a row or widen access.
 *
 * - **Few hits (the usual case).** FTS5's own snippet() on the indexed row, the same call the query
 *   made before: the same text and markers.
 * - **Many hits.** When a quick count finds more than `SNIPPET_LIMITS.maxHits` places in the text
 *   where a query phrase may start, snippet() runs on an excerpt of the text instead, indexed in a
 *   private in-memory table with the same tokenizer. The excerpt is the text up to the `maxHits`-th
 *   place (plus `contextChars`); when a phrase first appears only later, it is the stretch around
 *   the place where the last phrase first appears (`maxHits / 2` places either side, plus
 *   `contextChars`), so a window with every word can still be chosen. snippet() picks the best
 *   16-word window among windows that start at a hit; here it chooses among the excerpt's hits only,
 *   so a file with hundreds of hits may show another window than before. "…" is added where the
 *   excerpt cut the text and the window reaches the cut.
 * - The count over-approximates FTS5 (substrings at word starts, diacritics folded, a phrase by its
 *   longest word): when the excerpt holds no hit after all, the whole text's snippet() is used
 *   (exact, only slower). Each phrase is counted up to `countCap` places.
 */
export const SNIPPET_LIMITS = { maxHits: 200, contextChars: 512, countCap: 50_000 };

const snippetOfRow = db.query(`SELECT snippet(document_fts, 1, $hitStart, $hitEnd, '…', ${SNIPPET_TOKENS}) AS marked
  FROM document_fts WHERE document_fts MATCH $query AND document_fts.rowid = $rowid`);
const textOfRow = db.query("SELECT title, body FROM document_fts WHERE rowid = ?");

/** The tokenizer of `document_fts` (migration 060); the excerpt table must use the same one. */
export const DOCUMENT_FTS_TOKENIZE = "unicode61 remove_diacritics 2";
let excerptDb: Database | null = null;
function excerptIndex() {
  if (!excerptDb) {
    excerptDb = new Database(":memory:");
    excerptDb.exec(`CREATE VIRTUAL TABLE excerpt_fts USING fts5(title, body, tokenize='${DOCUMENT_FTS_TOKENIZE}')`);
  }
  return excerptDb;
}

const wordCharacter = /[\p{L}\p{N}\p{M}]/u;
/** Lower case without diacritics, for counting only (FTS5 folds the same way or further). */
const fold = (text: string) => (/[^\x00-\x7f]/.test(text) ? text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase() : text.toLowerCase());

type Phrase = { words: string[]; prefix: boolean };
/** The query's phrases as `buildFtsQuery` writes them: `"w1 w2"` with an optional `*` (prefix). */
function phrasesOf(query: string): Phrase[] {
  return [...query.matchAll(/"([^"]*)"(\*?)/g)].map((match) => ({ words: match[1]!.split(" ").filter(Boolean), prefix: match[2] === "*" }));
}

/**
 * The places in `folded` where each phrase may match, by position: where its longest word starts a
 * word (and, unless it is a prefix, ends one). Every FTS5 hit is among them, with some non-hits.
 */
function placesOf(folded: string, phrases: Phrase[]) {
  const places: Array<{ at: number; end: number; phrase: number }> = [];
  phrases.forEach((phrase, index) => {
    const words = phrase.words.map(fold);
    if (words.length === 0) return;
    const longest = words.reduce((best, word) => (word.length > best.length ? word : best));
    const exactEnd = !(phrase.prefix && longest === words[words.length - 1]);
    let found = 0;
    for (let at = folded.indexOf(longest); at >= 0 && found < SNIPPET_LIMITS.countCap; at = folded.indexOf(longest, at + 1)) {
      if (at > 0 && wordCharacter.test(folded[at - 1]!)) continue;
      if (exactEnd && at + longest.length < folded.length && wordCharacter.test(folded[at + longest.length]!)) continue;
      places.push({ at, end: at + longest.length, phrase: index });
      found += 1;
    }
  });
  return places.sort((a, b) => a.at - b.at);
}

/** The excerpt's bounds in `body`, or null when the text has few enough places for the whole-text snippet(). */
function excerptBounds(body: string, phrases: Phrase[]) {
  const folded = fold(body);
  const places = placesOf(folded, phrases);
  const max = SNIPPET_LIMITS.maxHits;
  if (places.length <= max) return null;
  // The place where the last phrase to appear first appears.
  const firstOf = new Map<number, number>();
  places.forEach((place, index) => { if (!firstOf.has(place.phrase)) firstOf.set(place.phrase, index); });
  const latestFirst = Math.max(...firstOf.values());
  const [from, to] = latestFirst < max ? [0, max - 1] : [latestFirst - max / 2, Math.min(places.length - 1, latestFirst + max / 2 - 1)];
  // Folding may change lengths outside ASCII: map positions proportionally (they only pick the cuts).
  const map = (at: number) => (folded.length === body.length ? at : Math.round((at / folded.length) * body.length));
  let start = from === 0 ? 0 : Math.max(0, map(places[from]!.at) - SNIPPET_LIMITS.contextChars);
  let end = Math.min(body.length, map(places[to]!.end) + SNIPPET_LIMITS.contextChars);
  // Cut between words, so the first and last words are whole; a cut with only separators beyond it is no cut.
  while (start > 0 && wordCharacter.test(body[start - 1]!)) start -= 1;
  while (end < body.length && wordCharacter.test(body[end]!)) end += 1;
  if (start > 0 && !wordCharacter.test(body.slice(0, start))) start = 0;
  if (end < body.length && !wordCharacter.test(body.slice(end))) end = body.length;
  return { start, end };
}

function excerptSnippet(title: string, body: string, phrases: Phrase[], query: string) {
  const bounds = excerptBounds(body, phrases);
  if (!bounds) return null;
  const index = excerptIndex();
  index.query("INSERT INTO excerpt_fts (rowid, title, body) VALUES (1, ?, ?)").run(title, body.slice(bounds.start, bounds.end));
  try {
    // OR keeps the phrases and their order (snippet() scores by phrase), and still matches when a
    // word of the query is outside the excerpt.
    const anyPhrase = query.match(/"[^"]*"\*?/g)!.join(" OR ");
    const row = index.query(`SELECT snippet(excerpt_fts, 1, ?, ?, '…', ${SNIPPET_TOKENS}) AS marked FROM excerpt_fts WHERE excerpt_fts MATCH ?`)
      .get(HIT_START, HIT_END, anyPhrase) as { marked: string } | null;
    if (!row || !row.marked.includes(HIT_START)) return null;
    let marked = row.marked;
    if (bounds.start > 0 && !marked.startsWith("…")) marked = `…${marked}`;
    if (bounds.end < body.length && !marked.endsWith("…")) marked = `${marked}…`;
    return marked;
  } finally {
    index.query("DELETE FROM excerpt_fts").run();
  }
}

function pageSnippets(query: string, rowids: number[]) {
  if (rowids.length === 0) return [];
  const phrases = phrasesOf(query);
  return rowids.map((rowid) => {
    const text = textOfRow.get(rowid) as { title: string; body: string } | null;
    const cheap = text && text.body.length > 0 ? excerptSnippet(text.title, text.body, phrases, query) : null;
    if (cheap !== null) return cheap;
    const row = snippetOfRow.get({ query, rowid, hitStart: HIT_START, hitEnd: HIT_END }) as { marked: string } | null;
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
