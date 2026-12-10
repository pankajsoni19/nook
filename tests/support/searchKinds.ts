/**
 * The full-text searches but Messages, as tests/searchSnippets.test.ts and tests/searchUnreadableStats.test.ts
 * drive them: each search's FTS5 table, the longest text it indexes for one item, its preview style,
 * its FTS5 query, a way to write an item straight into the database, and the search itself.
 */
import { db } from "./harness";
import { contactBook, seedCollectionRow, seedFile, seedForm, seedGoal, seedInteraction, seedNote, seedStandupAnswer, seedWhiteboard, type Found, type SearchKind } from "./searchRows";

export { contactBook };
export const shared = await import("../../server/searchSnippets");
const { buildFtsQuery, HIT_END, HIT_START, toSegments } = await import("../../server/search");
export const { searchNotes, searchPublishedNotes } = await import("../../server/searchRoutes");
export const { searchDocuments, searchDocumentsForKey } = await import("../../server/documentSearch");
export const { searchWhiteboards } = await import("../../server/whiteboards/search");
const { searchCollectionRows } = await import("../../server/collections/search");
const { searchScope } = await import("../../server/searchRegistry");
export const { searchCrm } = await import("../../server/crm/integrations");

export type Json = Record<string, any>;

/** T860: searches run in executor processes (server/searchPool.ts), inline when SEARCH_WORKERS=0. */
export const pool = await import("../../server/searchPool");
const executorCpuMs = async () => (await pool.probeSearchExecutorsForTests()).reduce((sum, probe) => sum + probe.cpuMs, 0);
/** The CPU time `work` (searches) takes wherever it runs: this process and the executors. */
export async function searchCpuMs(work: () => Promise<unknown>) {
  await pool.searchPoolReadyForTests();
  const executorsBefore = await executorCpuMs();
  const before = process.cpuUsage();
  await work();
  const used = process.cpuUsage(before);
  return (used.user + used.system) / 1000 + (await executorCpuMs()) - executorsBefore;
}
/** Rows left in the previews' private tables, in this process and in every idle executor. */
export const privateRows = async () => shared.snippetIndexRowsForTests() + (await pool.probeSearchExecutorsForTests()).reduce((sum, probe) => sum + probe.snippetRows, 0);
const words = (q: string) => q.trim().split(/\s+/).filter(Boolean).slice(0, 8).map((word) => `"${word.replace(/"/g, "")}"*`).join(" ");
const crmWords = (q: string) => q.toLowerCase().replace(/["*^:()]/g, " ").split(/\s+/).filter(Boolean).slice(0, 8).map((token) => `"${token}"*`).join(" ");
const segmentsOf = (raw: string) => JSON.stringify(toSegments(raw));
const foundOf = (results: Json[], truncated: boolean, preview: (hit: Json) => string): Found => ({
  ids: results.map((hit) => hit.id as string), previews: results.map(preview), titles: results.map((hit) => JSON.stringify(hit.title)), truncated
});
const scoped = (scope: string) => async (userId: string, q: string, limit: number) => await searchScope(scope)!.search({ userId, role: "member", q, limit }) as { results: Json[]; truncated: boolean };

export const KINDS: SearchKind[] = [
  {
    name: "notes (search page, ⌘K)", source: { table: "note_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 1_000_000, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedNote, shown: segmentsOf,
    search: async (userId, q, limit) => { const found = await searchNotes(userId, q, { folder: "all", limit }); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "search_notes (published)", source: { table: "note_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 1_000_000, style: { tokens: 16, marked: false },
    query: (q) => buildFtsQuery(q)!, seed: seedNote, shown: (raw) => raw,
    search: async (userId, q, limit) => { const found = await searchPublishedNotes(userId, q, { folderId: null, limit }); return foundOf(found.results, found.truncated, (hit) => hit.snippet); }
  },
  {
    name: "files", source: { table: "document_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 256 * 1024, style: { tokens: 16, marked: true },
    query: (q) => shared.distinctFtsQuery(buildFtsQuery(q)!), seed: seedFile, shown: segmentsOf,
    search: async (userId, q, limit) => { const found = await searchDocuments(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "whiteboards", source: { table: "whiteboard_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 64 * 1024, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedWhiteboard, shown: segmentsOf,
    search: async (userId, q, limit) => { const found = await searchWhiteboards(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "collection rows", source: { table: "collection_row_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 16 * 1024, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedCollectionRow, shown: segmentsOf,
    search: async (userId, q, limit) => { const found = await searchCollectionRows(userId, q, { collection: "all", limit }); return foundOf(found.results.map((hit) => ({ ...hit, id: hit.rowId })), found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "forms", source: { table: "forms_fts", title: "title", body: "body", bodyIndex: 2 }, cap: 70_000, style: { tokens: 12, marked: false },
    query: words, seed: seedForm, shown: (raw) => (raw || "Form").slice(0, 200),
    search: async (userId, q, limit) => { const found = await scoped("forms")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet); }
  },
  {
    name: "goals", source: { table: "goals_fts", title: "title", body: "body", bodyIndex: 2 }, cap: 40_000, style: { tokens: 12, marked: false },
    query: words, seed: seedGoal, shown: (raw) => raw.trim(),
    search: async (userId, q, limit) => { const found = await scoped("goals")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet ?? ""); }
  },
  {
    name: "standups", source: { table: "checkins_fts", body: "body", bodyIndex: 1 }, cap: 50_000, style: { tokens: 12, marked: false },
    query: words, seed: seedStandupAnswer, shown: (raw) => raw,
    search: async (userId, q, limit) => {
      const found = await scoped("standups")(userId, q, limit);
      return foundOf(found.results.filter((hit) => hit.kind === "checkin_round"), found.truncated, (hit) => (hit.snippet as string).slice((hit.snippet as string).indexOf(": ") + 2));
    }
  },
  {
    name: "contacts (⌘K)", source: { table: "crm_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 20_000, style: { tokens: 12, marked: false },
    query: crmWords, seed: seedInteraction, shown: (raw) => raw,
    search: async (userId, q, limit) => { const found = await scoped("contacts")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet ?? ""); }
  },
  {
    name: "search_crm", source: { table: "crm_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 20_000, style: { tokens: 12, marked: false }, truncates: false,
    query: crmWords, seed: (owner, title, text, options) => { const seeded = seedInteraction(owner, title, text, options); return { id: seeded.interaction, rowid: seeded.rowid }; }, shown: (raw) => raw,
    search: async (userId, q, limit) => { const hits = await searchCrm(userId, q, "interaction", limit) as Json[]; return foundOf(hits, false, (hit) => hit.snippet); }
  }
];

/** FTS5's snippet() over a row's whole indexed text: what each search returned before D1721. */
export function wholeRowPreview(kind: SearchKind, rowid: number, q: string) {
  const { table, bodyIndex } = kind.source;
  const [start, end] = kind.style.marked ? [HIT_START, HIT_END] : ["", ""];
  const row = db.query(`SELECT snippet(${table}, ${bodyIndex}, ?, ?, '…', ${kind.style.tokens}) AS marked FROM ${table} WHERE ${table} MATCH ? AND rowid = ?`).get(start, end, kind.query(q), rowid) as { marked: string };
  return kind.shown(row.marked, "");
}
