import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { contactBook, seedCollectionRow, seedFile, seedForm, seedGoal, seedInteraction, seedNote, seedStandupAnswer, seedWhiteboard, type Found, type SearchKind } from "./support/searchRows";

/**
 * Every full-text search but Messages builds its previews after ranking (D1721): stage 1 is the
 * search's own ranked, access-checked query returning index rowids; stage 2 (server/searchSnippets.ts)
 * builds the page's previews from bounded windows. Per search: the tokenizer the private tables
 * copy, previews of short texts byte for byte FTS5's whole-row snippet(), a CPU budget over texts
 * with thousands of hits, the private tables empty after a search and after an error, and access
 * (another person's item, a binned one, one outside a key's scope) on the long-text path.
 */

const shared = await import("../server/searchSnippets");
const { buildFtsQuery, HIT_END, HIT_START, toSegments } = await import("../server/search");
const { searchNotes, searchPublishedNotes } = await import("../server/searchRoutes");
const { searchDocuments, searchDocumentsForKey } = await import("../server/documentSearch");
const { searchWhiteboards } = await import("../server/whiteboards/search");
const { searchCollectionRows } = await import("../server/collections/search");
const { searchScope } = await import("../server/searchRegistry");
const { searchCrm } = await import("../server/crm/integrations");
const { cpuMs, HEAVY_TEST_TIMEOUT_MS } = await import("./support/cpuTime");

type Json = Record<string, any>;
const marked = (segments: Json[]) => segments.map((segment) => (segment.hit ? `${HIT_START}${segment.text}${HIT_END}` : segment.text)).join("");
const words = (q: string) => q.trim().split(/\s+/).filter(Boolean).slice(0, 8).map((word) => `"${word.replace(/"/g, "")}"*`).join(" ");
const crmWords = (q: string) => q.toLowerCase().replace(/["*^:()]/g, " ").split(/\s+/).filter(Boolean).slice(0, 8).map((token) => `"${token}"*`).join(" ");
const segmentsOf = (raw: string) => JSON.stringify(toSegments(raw));
const foundOf = (results: Json[], truncated: boolean, preview: (hit: Json) => string): Found => ({
  ids: results.map((hit) => hit.id as string), previews: results.map(preview), titles: results.map((hit) => JSON.stringify(hit.title)), truncated
});
const scoped = (scope: string) => (userId: string, q: string, limit: number) => searchScope(scope)!.search({ userId, role: "member", q, limit }) as { results: Json[]; truncated: boolean };

const KINDS: SearchKind[] = [
  {
    name: "notes (search page, ⌘K)", source: { table: "note_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 1_000_000, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedNote, shown: segmentsOf,
    search: (userId, q, limit) => { const found = searchNotes(userId, q, { folder: "all", limit }); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "search_notes (published)", source: { table: "note_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 1_000_000, style: { tokens: 16, marked: false },
    query: (q) => buildFtsQuery(q)!, seed: seedNote, shown: (raw) => raw,
    search: (userId, q, limit) => { const found = searchPublishedNotes(userId, q, { folderId: null, limit }); return foundOf(found.results, found.truncated, (hit) => hit.snippet); }
  },
  {
    name: "files", source: { table: "document_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 256 * 1024, style: { tokens: 16, marked: true },
    query: (q) => shared.distinctFtsQuery(buildFtsQuery(q)!), seed: seedFile, shown: segmentsOf,
    search: (userId, q, limit) => { const found = searchDocuments(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "whiteboards", source: { table: "whiteboard_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 64 * 1024, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedWhiteboard, shown: segmentsOf,
    search: (userId, q, limit) => { const found = searchWhiteboards(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "collection rows", source: { table: "collection_row_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 16 * 1024, style: { tokens: 16, marked: true },
    query: (q) => buildFtsQuery(q)!, seed: seedCollectionRow, shown: segmentsOf,
    search: (userId, q, limit) => { const found = searchCollectionRows(userId, q, { collection: "all", limit }); return foundOf(found.results.map((hit) => ({ ...hit, id: hit.rowId })), found.truncated, (hit) => JSON.stringify(hit.snippet)); }
  },
  {
    name: "forms", source: { table: "forms_fts", title: "title", body: "body", bodyIndex: 2 }, cap: 70_000, style: { tokens: 12, marked: false },
    query: words, seed: seedForm, shown: (raw) => (raw || "Form").slice(0, 200),
    search: (userId, q, limit) => { const found = scoped("forms")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet); }
  },
  {
    name: "goals", source: { table: "goals_fts", title: "title", body: "body", bodyIndex: 2 }, cap: 40_000, style: { tokens: 12, marked: false },
    query: words, seed: seedGoal, shown: (raw) => raw.trim(),
    search: (userId, q, limit) => { const found = scoped("goals")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet ?? ""); }
  },
  {
    name: "standups", source: { table: "checkins_fts", body: "body", bodyIndex: 1 }, cap: 50_000, style: { tokens: 12, marked: false },
    query: words, seed: seedStandupAnswer, shown: (raw) => raw,
    search: (userId, q, limit) => {
      const found = scoped("standups")(userId, q, limit);
      return foundOf(found.results.filter((hit) => hit.kind === "checkin_round"), found.truncated, (hit) => (hit.snippet as string).slice((hit.snippet as string).indexOf(": ") + 2));
    }
  },
  {
    name: "contacts (⌘K)", source: { table: "crm_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 20_000, style: { tokens: 12, marked: false },
    query: crmWords, seed: seedInteraction, shown: (raw) => raw,
    search: (userId, q, limit) => { const found = scoped("contacts")(userId, q, limit); return foundOf(found.results, found.truncated, (hit) => hit.snippet ?? ""); }
  },
  {
    name: "search_crm", source: { table: "crm_fts", title: "title", body: "body", bodyIndex: 1 }, cap: 20_000, style: { tokens: 12, marked: false },
    query: crmWords, seed: (owner, title, text, options) => { const seeded = seedInteraction(owner, title, text, options); return { id: seeded.interaction, rowid: seeded.rowid }; }, shown: (raw) => raw,
    search: (userId, q, limit) => { const hits = searchCrm(userId, q, "interaction", limit) as Json[]; return foundOf(hits, false, (hit) => hit.snippet); }
  }
];

/** FTS5's snippet() over a row's whole indexed text: what each search returned before D1721. */
function wholeRowPreview(kind: SearchKind, rowid: number, q: string) {
  const { table, bodyIndex } = kind.source;
  const [start, end] = kind.style.marked ? [HIT_START, HIT_END] : ["", ""];
  const row = db.query(`SELECT snippet(${table}, ${bodyIndex}, ?, ?, '…', ${kind.style.tokens}) AS marked FROM ${table} WHERE ${table} MATCH ? AND rowid = ?`).get(start, end, kind.query(q), rowid) as { marked: string };
  return kind.shown(row.marked, "");
}
const word = (prefix: string) => `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
const fill = (unit: string, size: number) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));

let me: Session;
let them: Session;
beforeAll(async () => {
  me = await createUser("Snippet reader");
  them = await createUser("Snippet other");
});
const savedHook = shared.snippetTestHooks.afterWindows;
afterEach(() => { shared.snippetTestHooks.afterWindows = savedHook; });

describe("previews after ranking, for every search but Messages (D1721)", () => {
  test("the private tables use the tokenizer of every table whose previews they build", () => {
    for (const table of new Set(KINDS.map((kind) => kind.source.table))) {
      const sql = (db.query("SELECT sql FROM sqlite_master WHERE name = ?").get(table) as { sql: string }).sql;
      expect({ table, same: sql.includes(`tokenize='${shared.SEARCH_FTS_TOKENIZE}'`) }).toEqual({ table, same: true });
    }
    expect(Object.isFrozen(shared.SNIPPET_LIMITS)).toBe(true);
  });

  for (const kind of KINDS) {
    describe(kind.name, () => {
      test("short texts: each preview is FTS5's whole-row snippet(), byte for byte; long uniform texts too", async () => {
        const term = word("sh");
        const second = word("se");
        const texts = [
          `Lead words here. The ${term} sits in the middle, near ${second}. ${"Tail words there. ".repeat(12)}${term} again.`,
          `${term} at the start, then ${second} and more words after it so the snippet has to choose.`,
          `Only ${second} here, then ${term}.`
        ];
        for (const text of texts) expect(text.length).toBeLessThanOrEqual(shared.SNIPPET_LIMITS.windowChars);
        const rows = texts.map((text, at) => kind.seed(me.userId, `Short ${at}`, text));
        rows.push(kind.seed(me.userId, `Uniform ${term}`, fill(`${term} plain line\n`, Math.min(kind.cap, 20_000))));
        for (const q of [term, `${term} ${second}`, term.slice(0, 5)]) {
          const found = await kind.search(me.userId, q, 50);
          const expected = rows.filter((_, at) => q !== `${term} ${second}` || at < 3);
          expect([...found.ids].sort()).toEqual(expected.map((row) => row.id).sort());
          for (const row of expected) {
            const at = found.ids.indexOf(row.id);
            expect({ q, at: rows.indexOf(row), preview: found.previews[at] }).toEqual({ q, at: rows.indexOf(row), preview: wholeRowPreview(kind, row.rowid, q) });
          }
        }
        expect(shared.snippetIndexRowsForTests()).toBe(0);
      });

      test("texts with thousands of hits each: a page of 50 stays within a CPU budget; the private tables are left empty", async () => {
        const person = await createUser(`Budget ${kind.name}`);
        const term = word("qa");
        const size = Math.min(kind.cap, 256 * 1024);
        const mine = Array.from({ length: 50 }, (_, at) => kind.seed(person.userId, `QA ${at}`, fill(`${term} C upload ${at}\n`, size)).id);
        for (let at = 0; at < 10; at += 1) kind.seed(them.userId, `Theirs ${at}`, fill(`${term} C upload ${at}\n`, size));
        await kind.search(person.userId, term, 50); // warm
        let found: Found = { ids: [], previews: [], titles: [], truncated: false };
        const cpu = cpuMs(() => { found = kind.search(person.userId, term, 50) as Found; });
        // Before D1721: whole-text snippet() for every matching row, quadratic in its hits (2.3 s for one 256 KiB note).
        expect({ kind: kind.name, over: cpu > 2000 }).toEqual({ kind: kind.name, over: false });
        expect([...found.ids].sort()).toEqual([...mine].sort());
        for (const preview of found.previews) expect(preview.toLowerCase()).toContain(term);
        expect(shared.snippetIndexRowsForTests()).toBe(0);
      }, HEAVY_TEST_TIMEOUT_MS);

      test("an error while building previews leaves the private tables empty", async () => {
        const term = word("er");
        kind.seed(me.userId, "Errors", fill(`${term} line\n`, 4000));
        shared.snippetTestHooks.afterWindows = () => { throw new Error("stopped for the test"); };
        let failed: unknown = null;
        try { await kind.search(me.userId, term, 10); } catch (error) { failed = error; }
        expect((failed as Error | null)?.message).toBe("stopped for the test");
        shared.snippetTestHooks.afterWindows = savedHook;
        expect(shared.snippetIndexRowsForTests()).toBe(0);
      });

      test("long texts: another person's item and a binned one are never found, nor their text shown", async () => {
        const term = word("ac");
        const secret = word("secret");
        const binnedWord = word("binned");
        const mine = kind.seed(me.userId, "Mine", fill(`${term} mine line\n`, 20_000));
        kind.seed(them.userId, "Theirs", fill(`${term} ${secret} line\n`, 20_000));
        kind.seed(me.userId, "Binned", fill(`${term} ${binnedWord} line\n`, 20_000), { binned: true });
        const found = await kind.search(me.userId, term, 50);
        expect(found.ids).toEqual([mine.id]);
        expect(JSON.stringify(found)).not.toContain(secret);
        expect(JSON.stringify(found)).not.toContain(binnedWord);
        expect((await kind.search(them.userId, term, 50)).ids).not.toContain(mine.id);
      });
    });
  }

  test("keys: items outside a key's notes, files, boards or contact books are not found on the long-text path", async () => {
    const term = word("key");
    const outside = word("outside");
    const long = (extra: string) => fill(`${term} ${extra} line\n`, 20_000);
    const noteIn = seedNote(me.userId, "In", long("inside"));
    seedNote(me.userId, "Out", long(outside));
    const notes = searchPublishedNotes(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "n.id = $keyNote", params: { keyNote: noteIn.id } } });
    expect(notes.results.map((hit) => hit.id)).toEqual([noteIn.id]);
    expect(notes.truncated).toBe(false);
    expect(JSON.stringify(notes)).not.toContain(outside);
    const fileIn = seedFile(me.userId, "In", long("inside"));
    seedFile(me.userId, "Out", long(outside));
    const files = searchDocumentsForKey(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "d.id = $keyFile", params: { keyFile: fileIn.id } } });
    expect(files.results.map((hit) => hit.id)).toEqual([fileIn.id]);
    expect(JSON.stringify(files)).not.toContain(outside);
    const boardIn = seedWhiteboard(me.userId, "In", long("inside"));
    seedWhiteboard(me.userId, "Out", long(outside));
    const boards = searchWhiteboards(me.userId, term, 10, { ids: [boardIn.id] });
    expect(boards.results.map((hit) => hit.id)).toEqual([boardIn.id]);
    expect(JSON.stringify(boards)).not.toContain(outside);
    // Contacts: a key limited to other books finds nothing of this one.
    const inBook = seedInteraction(me.userId, "In", long(outside));
    expect(contactBook(me.userId)).toBe(inBook.book);
    const crm = searchCrm(me.userId, term, "interaction", 10, [crypto.randomUUID()]) as Json[];
    expect(crm).toEqual([]);
    const crmIn = searchCrm(me.userId, term, "interaction", 10, [inBook.book]) as Json[];
    expect(crmIn.map((hit) => hit.id)).toEqual([inBook.interaction]);
    expect(shared.snippetIndexRowsForTests()).toBe(0);
  });
});
