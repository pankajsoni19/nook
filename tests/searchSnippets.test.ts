import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { seedFile, seedInteraction, seedNote, seedWhiteboard, type Found } from "./support/searchRows";
import { contactBook, KINDS, pool, privateRows, searchCpuMs, searchCrm, searchDocumentsForKey, searchPublishedNotes, searchWhiteboards, shared, wholeRowPreview, type Json } from "./support/searchKinds";

/**
 * Every full-text search but Messages builds its previews after ranking (D1721): stage 1 is the
 * search's own ranked, access-checked query returning index rowids; stage 2 (server/searchSnippets.ts)
 * builds the page's previews from bounded windows. Per search: the tokenizer the private tables
 * copy, previews of short texts byte for byte FTS5's whole-row snippet(), a CPU budget over texts
 * with thousands of hits, the private tables empty after a search and after an error, and access
 * (another person's item, a binned one, one outside a key's scope) on the long-text path.
 */

const { HEAVY_TEST_TIMEOUT_MS } = await import("./support/cpuTime");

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
        expect(await privateRows()).toBe(0);
      });

      test("texts with thousands of hits each: a page of 50 stays within a CPU budget; the private tables are left empty", async () => {
        const person = await createUser(`Budget ${kind.name}`);
        const term = word("qa");
        const size = Math.min(kind.cap, 256 * 1024);
        const mine = Array.from({ length: 50 }, (_, at) => kind.seed(person.userId, `QA ${at}`, fill(`${term} C upload ${at}\n`, size)).id);
        for (let at = 0; at < 10; at += 1) kind.seed(them.userId, `Theirs ${at}`, fill(`${term} C upload ${at}\n`, size));
        await kind.search(person.userId, term, 50); // warm
        let found: Found = { ids: [], previews: [], titles: [], truncated: false };
        const cpu = await searchCpuMs(async () => { found = await kind.search(person.userId, term, 50); });
        // Before D1721: whole-text snippet() for every matching row, quadratic in its hits (2.3 s for one 256 KiB note).
        expect({ kind: kind.name, over: cpu > 2000 }).toEqual({ kind: kind.name, over: false });
        expect([...found.ids].sort()).toEqual([...mine].sort());
        for (const preview of found.previews) expect(preview.toLowerCase()).toContain(term);
        expect(await privateRows()).toBe(0);
      }, HEAVY_TEST_TIMEOUT_MS);

      test("an error while building previews leaves the private tables empty", async () => {
        // The hook is this process's: the search runs inline here (an executor's errors: tests/searchPool.test.ts).
        const settings = pool.searchPoolSettingsForTests();
        pool.configureSearchPoolForTests({ workers: 0 });
        const term = word("er");
        kind.seed(me.userId, "Errors", fill(`${term} line\n`, 4000));
        shared.snippetTestHooks.afterWindows = () => { throw new Error("stopped for the test"); };
        let failed: unknown = null;
        try { await kind.search(me.userId, term, 10); } catch (error) { failed = error; }
        expect((failed as Error | null)?.message).toBe("stopped for the test");
        shared.snippetTestHooks.afterWindows = savedHook;
        expect(await privateRows()).toBe(0);
        pool.configureSearchPoolForTests(settings);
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
    const notes = await searchPublishedNotes(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "n.id = $keyNote", params: { keyNote: noteIn.id } } });
    expect(notes.results.map((hit) => hit.id)).toEqual([noteIn.id]);
    expect(notes.truncated).toBe(false);
    expect(JSON.stringify(notes)).not.toContain(outside);
    const fileIn = seedFile(me.userId, "In", long("inside"));
    seedFile(me.userId, "Out", long(outside));
    const files = await searchDocumentsForKey(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "d.id = $keyFile", params: { keyFile: fileIn.id } } });
    expect(files.results.map((hit) => hit.id)).toEqual([fileIn.id]);
    expect(JSON.stringify(files)).not.toContain(outside);
    const boardIn = seedWhiteboard(me.userId, "In", long("inside"));
    seedWhiteboard(me.userId, "Out", long(outside));
    const boards = await searchWhiteboards(me.userId, term, 10, { ids: [boardIn.id] });
    expect(boards.results.map((hit) => hit.id)).toEqual([boardIn.id]);
    expect(JSON.stringify(boards)).not.toContain(outside);
    // Contacts: a key limited to other books finds nothing of this one.
    const inBook = seedInteraction(me.userId, "In", long(outside));
    expect(contactBook(me.userId)).toBe(inBook.book);
    const crm = await searchCrm(me.userId, term, "interaction", 10, [crypto.randomUUID()]) as Json[];
    expect(crm).toEqual([]);
    const crmIn = await searchCrm(me.userId, term, "interaction", 10, [inBook.book]) as Json[];
    expect(crmIn.map((hit) => hit.id)).toEqual([inBook.interaction]);
    expect(await privateRows()).toBe(0);
  });

  for (const kind of KINDS.filter((each) => ["notes (search page, ⌘K)", "files", "forms"].includes(each.name))) {
    test(`${kind.name}: short texts' previews never ask the main index, where a prefix that 400,000 words start with costs a merge per row`, async () => {
      const person = await createUser(`Prefix ${kind.name}`);
      const stem = `q${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`;
      // Another person's texts: 400,000 different words that start with the stem, one position each.
      db.transaction(() => {
        for (let at = 0; at < 16; at += 1) kind.seed(them.userId, `Words ${at}`, Array.from({ length: 25_000 }, () => `${stem}${crypto.randomUUID().slice(0, 8)}`).join(" "));
      })();
      const mine = Array.from({ length: 20 }, (_, at) => kind.seed(person.userId, `Short ${at}`, `a short text with ${stem}x in it ${at}`).id);
      let found: { ids: string[] } = { ids: [] };
      const cpu = await searchCpuMs(async () => { found = await kind.search(person.userId, stem, 20); });
      expect([...found.ids].sort()).toEqual([...mine].sort());
      // With a main-index snippet() per row: about 0.13 s a row, 2.6 s for the page.
      expect({ kind: kind.name, over: cpu > 1000 }).toEqual({ kind: kind.name, over: false });
    }, HEAVY_TEST_TIMEOUT_MS);
  }
});
