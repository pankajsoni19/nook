import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { seedFile, seedInteraction, seedNote, seedWhiteboard } from "./support/searchRows";
import { KINDS, searchCrm, searchDocumentsForKey, searchPublishedNotes, searchWhiteboards, shared } from "./support/searchKinds";

/**
 * The bound on every full-text search's ranked query but Messages' (D1722, T860): a gate counts the
 * positions of the query's words in the index (at most `positions` vocabulary entries read); within
 * it the ranked query runs unchanged, over it the newest readable items are checked a few at a time
 * for at most `budgetMs`. CPU budgets over 300 dense texts readable by one member, ordinary searches
 * unchanged, the probed path's access (others', binned, keys), titles and `truncated`, and a
 * member's few readable matches never crowded out by others' newer ones.
 */

const bound = await import("../server/searchBound");
const { cpuMs, HEAVY_TEST_TIMEOUT_MS } = await import("./support/cpuTime");
const { searchDocuments } = await import("../server/documentSearch");
const { searchNotes } = await import("../server/searchRoutes");

const word = (prefix: string) => `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
const fill = (unit: string, size: number) => unit.repeat(Math.max(1, Math.floor(size / unit.length)));

let me: Session;
let them: Session;
beforeAll(async () => {
  me = await createUser("Bound reader");
  them = await createUser("Bound other");
});
afterEach(() => { bound.searchBoundForTests.override = null; });

describe("the ranked query's bound (D1722)", () => {
  test("the gate counts each word's positions once per place it holds in the query, prefixes by their range, and stops at the budget", () => {
    const one = word("gw");
    const two = word("gv");
    // 10 of one (5 in the title of each of 2 rows) and 3 of two.
    seedFile(me.userId, `${one} ${one} ${one} ${one} ${one}`, `${two} ${two}`);
    seedFile(me.userId, `${one} ${one} ${one} ${one} ${one}`, two);
    const query = (text: string) => text;
    expect(bound.positionsWithin("document_fts", query(`"${one}"`), 10)).toBe(true);
    expect(bound.positionsWithin("document_fts", query(`"${one}"`), 9)).toBe(false);
    // `"one one"` holds the word twice: 20.
    expect(bound.positionsWithin("document_fts", query(`"${one} ${one}"`), 20)).toBe(true);
    expect(bound.positionsWithin("document_fts", query(`"${one} ${one}"`), 19)).toBe(false);
    expect(bound.positionsWithin("document_fts", query(`"${one}" "${two}"`), 13)).toBe(true);
    expect(bound.positionsWithin("document_fts", query(`"${one}" "${two}"`), 12)).toBe(false);
    // A prefix counts every word it starts: both words start with "g".
    expect(bound.positionsWithin("document_fts", query(`"${one.slice(0, 4)}"*`), 10)).toBe(true);
    expect(bound.positionsWithin("document_fts", query(`"${one.slice(0, 4)}"*`), 9)).toBe(false);
    // Folded as the index folds them.
    expect(bound.positionsWithin("document_fts", query(`"${one.toUpperCase()}"`), 9)).toBe(false);
  });

  test("ordinary searches take the ranked path and return what the ranked query returns", async () => {
    const common = word("oc");
    const rare = word("or");
    for (const kind of KINDS) {
      const person = await createUser(`Ordinary ${kind.name}`);
      for (let at = 0; at < 60; at += 1) {
        const words = Array.from({ length: 150 }, (_, w) => `lorem${(at * 7 + w) % 97}`).join(" ");
        kind.seed(person.userId, `Item ${at} ${at % 5 === 0 ? common : ""}`, `${words} ${common} ${at % 10 === 0 ? rare : ""} ${words}`);
      }
      for (const q of [common, `${common} ${rare}`, common.slice(0, 4), "lorem1"]) {
        const found = await kind.search(person.userId, q, 20);
        expect({ kind: kind.name, q, path: bound.searchBoundForTests.lastPath }).toEqual({ kind: kind.name, q, path: "ranked" });
        bound.searchBoundForTests.override = { positions: Number.MAX_SAFE_INTEGER };
        expect({ kind: kind.name, q, found: await kind.search(person.userId, q, 20) }).toEqual({ kind: kind.name, q, found });
        bound.searchBoundForTests.override = null;
      }
    }
  }, HEAVY_TEST_TIMEOUT_MS);

  for (const kind of KINDS) {
    test(`${kind.name}: 300 dense texts readable by one member stay within a CPU budget; others' are never shown`, async () => {
      const person = await createUser(`Dense ${kind.name}`);
      const size = Math.min(kind.cap, 64 * 1024);
      const dense = fill("a ", size);
      const mine = new Set<string>();
      db.transaction(() => {
        for (let at = 0; at < 300; at += 1) mine.add(kind.seed(person.userId, `Dense ${at}`, dense).id);
        for (let at = 0; at < 20; at += 1) kind.seed(them.userId, `Theirs ${at}`, dense);
      })();
      const queries = kind.style.tokens === 16
        ? [`"a" "a a" "a a a" "a a a a"`, `"a a a a a a a a" "a a a a a a a" "a a a a a a" "a a a a a"`]
        : ["a a-a a-a-a a-a-a-a", "a-a-a-a-a-a-a-a a-a-a-a-a-a-a a-a-a-a-a-a a-a-a-a-a"];
      for (const q of queries) {
        let found = { ids: [] as string[], truncated: false };
        const cpu = cpuMs(() => { found = kind.search(person.userId, q, 50) as typeof found; });
        // Before D1722 the ranked query read every position: 300 texts of 64 KiB, 4-12 s of CPU.
        expect({ kind: kind.name, q, path: bound.searchBoundForTests.lastPath, over: cpu > 1500 }).toEqual({ kind: kind.name, q, path: "probed", over: false });
        expect(found.ids.length).toBeGreaterThan(0);
        for (const id of found.ids) expect(mine.has(id)).toBe(true);
        if (kind.truncates !== false) expect(found.truncated).toBe(true);
      }
      expect(shared.snippetIndexRowsForTests()).toBe(0);
    }, HEAVY_TEST_TIMEOUT_MS);
  }

  for (const kind of KINDS) {
    test(`${kind.name}: the probed path finds what the ranked query finds, newest first, with the same titles; binned and others' items stay out`, async () => {
      const person = await createUser(`Probe ${kind.name}`);
      const term = word("pb");
      const secret = word("secret");
      const base = Date.parse("2098-01-01T00:00:00Z");
      const rows = Array.from({ length: 12 }, (_, at) => kind.seed(person.userId, `Title ${at % 3 === 0 ? term : "plain"} ${at}`, `${fill("lorem ", 300)} ${term} ${at % 2 ? "odd" : "even"} ${fill("ipsum ", 300)}`, { time: new Date(base + at * 60_000).toISOString() }));
      kind.seed(person.userId, "Binned", `${term} ${secret}`, { binned: true, time: new Date(base + 99 * 60_000).toISOString() });
      kind.seed(them.userId, "Theirs", `${term} ${secret}`, { time: new Date(base + 98 * 60_000).toISOString() });
      const ranked = await kind.search(person.userId, term, 50);
      expect(bound.searchBoundForTests.lastPath).toBe("ranked");
      bound.searchBoundForTests.override = { positions: 0 };
      const probed = await kind.search(person.userId, term, 50);
      expect(bound.searchBoundForTests.lastPath).toBe("probed");
      expect([...probed.ids].sort()).toEqual([...ranked.ids].sort());
      expect(probed.truncated).toBe(false);
      const byId = (found: typeof ranked) => Object.fromEntries(found.ids.map((id, at) => [id, { title: found.titles[at], preview: found.previews[at] }]));
      expect(byId(probed)).toEqual(byId(ranked));
      expect(JSON.stringify(probed)).not.toContain(secret);
      // Newest first (standups and contacts order by the answer or the index row; the seed writes them in time order).
      expect(probed.ids).toEqual([...rows].reverse().map((row) => row.id).filter((id) => probed.ids.includes(id)));
      // Fewer candidates than readable items: the page is what they hold, and `truncated` says more may match.
      bound.searchBoundForTests.override = { positions: 0, candidates: 5 };
      const few = await kind.search(person.userId, term, 50);
      // (Five index rows: contacts count their people's own rows too.)
      expect(few.ids.length).toBeGreaterThan(0);
      expect(few.ids.length).toBeLessThanOrEqual(5);
      expect(few.ids).toEqual(probed.ids.slice(0, few.ids.length));
      if (kind.truncates !== false) expect(few.truncated).toBe(true);
      expect(shared.snippetIndexRowsForTests()).toBe(0);
    });
  }

  for (const kind of KINDS) {
    test(`${kind.name}: on the probed path, newer matching items a member cannot read never take the candidates' places`, async () => {
      const person = await createUser(`Crowd ${kind.name}`);
      const term = word("cr");
      const secret = word("secret");
      // The member's three items, then 60 newer ones of another person that match too.
      const mine = [0, 1, 2].map((at) => kind.seed(person.userId, `Mine ${at}`, `${term} mine ${at}`, { time: new Date(Date.parse("2099-01-01T00:00:00Z") + at * 60_000).toISOString() }).id);
      db.transaction(() => {
        for (let at = 0; at < 60; at += 1) kind.seed(them.userId, `Theirs ${at}`, `${term} ${secret} ${at}`, { time: new Date(Date.parse("2100-01-01T00:00:00Z") + at * 60_000).toISOString() });
      })();
      // Five candidates: were the other person's rows candidates, they would be all five.
      bound.searchBoundForTests.override = { positions: 0, candidates: 5 };
      const found = await kind.search(person.userId, term, 50);
      expect(bound.searchBoundForTests.lastPath).toBe("probed");
      expect({ kind: kind.name, ids: [...found.ids].sort() }).toEqual({ kind: kind.name, ids: [...mine].sort() });
      expect(JSON.stringify(found)).not.toContain(secret);
    });
  }

  test("a member whose few items match among many dense ones of another person: the real gate trips, and all theirs are found, not truncated", async () => {
    const person = await createUser("Few readable");
    const term = word("few");
    // 60 dense files and 60 dense notes of another person: 1.3 million positions of `ab` each, over the gate.
    db.transaction(() => {
      for (let at = 0; at < 60; at += 1) {
        seedFile(them.userId, `Dense ${at}`, `${fill("ab ", 64 * 1024)} ${term}`);
        seedNote(them.userId, `Dense ${at}`, `${fill("ab ", 64 * 1024)} ${term}`);
      }
    })();
    const files = [0, 1, 2].map((at) => seedFile(person.userId, `Mine ${at}`, `ab few words and ${term} here ${at}`).id);
    const notes = [0, 1].map((at) => seedNote(person.userId, `Mine ${at}`, `ab note and ${term} ${at}`).id);
    const foundFiles = searchDocuments(person.userId, `ab ${term}`, 50);
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(foundFiles.results.map((hit) => hit.id).sort()).toEqual([...files].sort());
    // Their readable items are fewer than the candidates: every one was checked.
    expect(foundFiles.truncated).toBe(false);
    const foundNotes = searchNotes(person.userId, `ab ${term}`, { folder: "all", limit: 50 });
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(foundNotes.results.map((hit) => hit.id).sort()).toEqual([...notes].sort());
    expect(foundNotes.truncated).toBe(false);
    // The other person's own search over their dense items is cut by the budget and says so.
    const theirs = searchDocuments(them.userId, `ab ${term}`, 50);
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(theirs.truncated).toBe(true);
  }, HEAVY_TEST_TIMEOUT_MS);

  for (const kind of KINDS.filter((each) => ["notes (search page, ⌘K)", "files", "forms"].includes(each.name))) {
    test(`${kind.name}: short texts' previews never ask the main index, where a prefix that 400,000 words start with costs a merge per row`, async () => {
      const person = await createUser(`Prefix ${kind.name}`);
      const stem = `q${crypto.randomUUID().replace(/-/g, "").slice(0, 4)}`;
      // Another person's texts: 400,000 different words that start with the stem, one position each (within the gate).
      db.transaction(() => {
        for (let at = 0; at < 16; at += 1) kind.seed(them.userId, `Words ${at}`, Array.from({ length: 25_000 }, () => `${stem}${crypto.randomUUID().slice(0, 8)}`).join(" "));
      })();
      const mine = Array.from({ length: 20 }, (_, at) => kind.seed(person.userId, `Short ${at}`, `a short text with ${stem}x in it ${at}`).id);
      let found: { ids: string[] } = { ids: [] };
      const cpu = cpuMs(() => { found = kind.search(person.userId, stem, 20) as typeof found; });
      expect(bound.searchBoundForTests.lastPath).toBe("ranked");
      expect([...found.ids].sort()).toEqual([...mine].sort());
      // With a main-index snippet() per row: about 0.13 s a row, 2.6 s for the page.
      expect({ kind: kind.name, over: cpu > 1000 }).toEqual({ kind: kind.name, over: false });
    }, HEAVY_TEST_TIMEOUT_MS);
  }

  test("keys: on the probed path, items outside a key's notes, files, boards or contact books are not found", () => {
    bound.searchBoundForTests.override = { positions: 0 };
    const term = word("pk");
    const outside = word("outside");
    const noteIn = seedNote(me.userId, "In", `${term} inside`);
    seedNote(me.userId, "Out", `${term} ${outside}`);
    const notes = searchPublishedNotes(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "n.id = $keyNote", params: { keyNote: noteIn.id } } });
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(notes.results.map((hit) => hit.id)).toEqual([noteIn.id]);
    expect(JSON.stringify(notes)).not.toContain(outside);
    const fileIn = seedFile(me.userId, "In", `${term} inside`);
    seedFile(me.userId, "Out", `${term} ${outside}`);
    const files = searchDocumentsForKey(me.userId, term, { folderId: null, limit: 10, keyScope: { sql: "d.id = $keyFile", params: { keyFile: fileIn.id } } });
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(files.results.map((hit) => hit.id)).toEqual([fileIn.id]);
    expect(JSON.stringify(files)).not.toContain(outside);
    const boardIn = seedWhiteboard(me.userId, "In", `${term} inside`);
    seedWhiteboard(me.userId, "Out", `${term} ${outside}`);
    const boards = searchWhiteboards(me.userId, term, 10, { ids: [boardIn.id] });
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(boards.results.map((hit) => hit.id)).toEqual([boardIn.id]);
    expect(JSON.stringify(boards)).not.toContain(outside);
    const inBook = seedInteraction(me.userId, "In", `${term} ${outside}`);
    expect(searchCrm(me.userId, term, "interaction", 10, [crypto.randomUUID()])).toEqual([]);
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect((searchCrm(me.userId, term, "interaction", 10, [inBook.book]) as Array<{ id: string }>).map((hit) => hit.id)).toEqual([inBook.interaction]);
    expect(shared.snippetIndexRowsForTests()).toBe(0);
  });

  test("a 2 MB note of one word: the search still ends within its budget", () => {
    const person = me;
    const text = fill("a ", 2_000_000);
    db.transaction(() => { for (let at = 0; at < 30; at += 1) seedNote(person.userId, `Huge ${at}`, text); })();
    let found: ReturnType<typeof searchNotes> = { results: [], truncated: false };
    const cpu = cpuMs(() => { found = searchNotes(person.userId, `"a a a a a a a a" "a a a a a a a" "a a a a a a" "a a a a a"`, { folder: "all", limit: 50 }); });
    expect(bound.searchBoundForTests.lastPath).toBe("probed");
    expect(cpu).toBeLessThan(3000);
    expect(found.results.length).toBeGreaterThan(0);
    expect(found.truncated).toBe(true);
  }, HEAVY_TEST_TIMEOUT_MS);
});
