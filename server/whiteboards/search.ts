import { db, now } from "../db";
import { buildFtsQuery, cleanIndexText, HIT_END, HIT_START, toSegments, type Segment } from "../search";
import { readableDocumentPredicate } from "../documentAccess";
import { MARKED_SNIPPETS, pageSnippets, type FtsTextSource } from "../searchSnippets";
import { boundedRows } from "../searchBound";
import { sceneTexts, whiteboardDisplayName, type CanonicalScene } from "../../shared/whiteboardScene";

/**
 * Whiteboard search (whiteboard plan D204, T171): a mapping table and an FTS5 table like
 * Collections (D57). The title is the board's name without its suffix; the body is the text of its
 * text elements (the original text when wrapped) and its frame names, capped at 64 KiB. Rows are
 * written in the transaction of each save and rename; binned boards stay indexed so a restore finds
 * them again, and the query filters them out. Purge cascades the mapping, and a trigger the FTS row.
 */
export const WHITEBOARD_INDEX_BODY_BYTES = 64 * 1024;

const deleteMapping = db.query("DELETE FROM whiteboard_search WHERE document_id = ?");
const insertMapping = db.query("INSERT INTO whiteboard_search (document_id, source_sha256, indexed_at) VALUES (?, ?, ?)");
const insertFts = db.query("INSERT INTO whiteboard_fts (rowid, title, body) VALUES (?, ?, ?)");

export const isWhiteboard = (documentId: string) => Boolean(db.query("SELECT 1 FROM whiteboards WHERE document_id = ?").get(documentId));

function truncateBytes(value: string, maxBytes: number) {
  const bytes = new TextEncoder().encode(value);
  if (bytes.byteLength <= maxBytes) return value;
  return new TextDecoder().decode(bytes.subarray(0, maxBytes)).replace(/�$/, "");
}

/** The body a scene is indexed with (pure). */
export function whiteboardSearchBody(scene: CanonicalScene) {
  const { texts, frameNames } = sceneTexts(scene);
  return truncateBytes(cleanIndexText([...frameNames, ...texts.map((item) => item.text)].join("\n")), WHITEBOARD_INDEX_BODY_BYTES);
}

/** Replaces a board's index entry. Call inside the transaction that wrote the scene. */
export function indexWhiteboard(documentId: string, name: string, scene: CanonicalScene, sourceSha256: string) {
  deleteMapping.run(documentId);
  const mapping = Number(insertMapping.run(documentId, sourceSha256, now()).lastInsertRowid);
  insertFts.run(mapping, cleanIndexText(whiteboardDisplayName(name)), whiteboardSearchBody(scene));
}

/** A rename changes only the title (called inside the rename transaction; a no-op for other files). */
export function renameWhiteboardIndex(documentId: string, name: string) {
  db.query("UPDATE whiteboard_fts SET title = ? WHERE rowid = (SELECT id FROM whiteboard_search WHERE document_id = ?)")
    .run(cleanIndexText(whiteboardDisplayName(name)), documentId);
}

export type WhiteboardSearchHit = { id: string; name: string; title: Segment[]; snippet: Segment[]; owner_name: string; is_owner: 0 | 1; updated_at: string };

/** Where board texts are (migration 030): previews are built for the returned page only (D1721). */
export const WHITEBOARD_TEXT: FtsTextSource = Object.freeze({ table: "whiteboard_fts", title: "title", body: "body", bodyIndex: 1 });
/**
 * `stage`: `ranked` is the search (MATCH, bm25, LIMIT); `probe` is the same query for the index rows
 * in `$probe` instead of the MATCH, with the plain title, for a query over the position budget: each
 * row's text is matched in a private table (server/searchBound.ts, D1722).
 */
const searchSql = (stage: "ranked" | "probe") => `
  SELECT d.id, d.name, u.display_name AS owner_name, CASE WHEN d.owner_id = $userId THEN 1 ELSE 0 END AS is_owner, d.updated_at,
         ${stage === "probe" ? "whiteboard_fts.title" : "highlight(whiteboard_fts, 0, $hitStart, $hitEnd)"} AS title_marked,
         whiteboard_fts.rowid AS fts_rowid
  FROM whiteboard_fts
  JOIN whiteboard_search s ON s.id = whiteboard_fts.rowid
  JOIN documents d ON d.id = s.document_id AND d.purpose = 'file' AND d.purge_started_at IS NULL
  JOIN whiteboards w ON w.document_id = d.id
  JOIN users u ON u.id = d.owner_id
  WHERE ${stage === "probe" ? "whiteboard_fts.rowid IN (SELECT value FROM json_each($probe))" : "whiteboard_fts MATCH $query"} AND ${readableDocumentPredicate}
    AND ($ids IS NULL OR d.id IN (SELECT value FROM json_each($ids)))
  ${stage === "ranked" ? `ORDER BY bm25(whiteboard_fts, 8.0, 1.0), d.updated_at DESC
  LIMIT $limit OFFSET $offset` : ""}
`;
const searchQuery = db.query(searchSql("ranked"));
const probeQuery = db.query(searchSql("probe"));
/** The index rows of boards the caller can read, newest first (the candidates over the position budget, D1722). */
const candidatesQuery = db.query(`
  SELECT s.id AS rowid FROM whiteboard_search s
  JOIN documents d ON d.id = s.document_id AND d.purpose = 'file' AND d.purge_started_at IS NULL
  JOIN whiteboards w ON w.document_id = d.id
  WHERE ${readableDocumentPredicate}
    AND ($ids IS NULL OR d.id IN (SELECT value FROM json_each($ids)))
  ORDER BY d.updated_at DESC, d.id DESC LIMIT $candidates`);

/**
 * Boards the caller can read that match `q`. The ACL is part of the query, before LIMIT (T171); the
 * page's previews are built afterwards from the rows it returned (server/searchSnippets.ts).
 */
export function searchWhiteboards(userId: string, q: string, limit: number, options: { offset?: number; ids?: readonly string[] } = {}) {
  const query = buildFtsQuery(q);
  if (query === null) return { results: [] as WhiteboardSearchHit[], truncated: false };
  const params = { userId, query, hitStart: HIT_START, hitEnd: HIT_END, limit: limit + 1, offset: options.offset ?? 0, ids: options.ids ? JSON.stringify(options.ids) : null };
  type Found = Omit<WhiteboardSearchHit, "title" | "snippet"> & { title_marked: string; fts_rowid: number };
  const { rows, complete } = boundedRows<Found>({
    source: WHITEBOARD_TEXT, query, limit: limit + 1, offset: options.offset ?? 0,
    ranked: () => searchQuery.all(params) as Found[],
    candidates: (count) => (candidatesQuery.all({ ...params, candidates: count }) as Array<{ rowid: number }>).map((row) => row.rowid),
    probe: (rowids) => probeQuery.all({ ...params, probe: JSON.stringify(rowids) }) as Found[]
  });
  const page = rows.slice(0, limit);
  const snippets = pageSnippets(WHITEBOARD_TEXT, query, page.map((row) => row.fts_rowid), MARKED_SNIPPETS);
  const results = page.map(({ title_marked, fts_rowid, ...row }, index): WhiteboardSearchHit => ({
    ...row, name: whiteboardDisplayName(row.name), title: toSegments(title_marked), snippet: toSegments(snippets[index]!)
  }));
  return { results, truncated: rows.length > limit || !complete };
}

