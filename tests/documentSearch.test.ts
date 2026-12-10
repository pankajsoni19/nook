import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { createUser, db, request, type Session } from "./support/harness";
import { registeredMigrationIds, runMigrations } from "../server/migrations";
import type { Migration } from "../server/migrations/types";

/**
 * Lane FTS (migration 060): the Files full-text index. Sync on upload, rename, Bin, restore, and
 * purge; access exactly as `read_document_text` (Files listing access); ranking; the backfill;
 * storage trouble; and the migration. The local store here (S3 off); tests/s3Flows.test.ts indexes
 * through the S3 backend.
 */

const search = await import("../server/documentSearch");
const { DOCUMENT_INDEX_LIMITS, documentIndexDeps, documentIndexReady, indexDocumentsOnce, resetDocumentIndexForTests, scheduleDocumentIndex, whenDocumentIndexIdle } = search;
const { resetSearchRateLimit } = await import("../server/searchRoutes");
const { StorageUnavailableError } = await import("../server/objectStore");
const { PDF_TEXT_LIMITS } = await import("../server/pdfText");
const { makePdf } = await import("./support/pdf");
const { buildFtsQuery, toSegments } = await import("../server/search");
const { cpuMs, cpuMsAsync, HEAVY_TEST_TIMEOUT_MS } = await import("./support/cpuTime");


type Json = Record<string, any>;
let owner: Session;
let other: Session;
const savedLimits = { ...DOCUMENT_INDEX_LIMITS };
const savedRead = documentIndexDeps.readText;
const savedPdf = documentIndexDeps.readPdfText;

async function api(session: Session, method: string, path: string, body?: unknown) {
  const response = await request(path, method === "GET" ? {} : { method, body: JSON.stringify(body ?? {}) }, session);
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Json };
}
async function upload(session: Session, name: string, text: string | Uint8Array, type = "text/markdown") {
  const form = new FormData();
  form.append("file", new Blob([text], { type }), name);
  const response = await request("/files", { method: "POST", body: form }, session);
  expect(response.status).toBe(201);
  return ((await response.json()) as { document: { id: string } }).document.id;
}
async function find(session: Session, q: string, limit = 20) {
  resetSearchRateLimit();
  await whenDocumentIndexIdle();
  const answer = await api(session, "GET", `/search?${new URLSearchParams({ q, scope: "files", limit: String(limit) })}`);
  expect(answer.status).toBe(200);
  return answer.body as { results: Json[]; truncated: boolean };
}
const ids = (body: { results: Json[] }) => body.results.map((hit) => hit.id as string);
const word = (prefix: string) => `${prefix}${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
const row = (id: string) => db.query("SELECT body_state, source_sha256 FROM document_search WHERE document_id = ?").get(id) as { body_state: string; source_sha256: string } | null;

beforeAll(async () => {
  owner = await createUser("FTS owner");
  other = await createUser("FTS other");
});
afterEach(() => {
  Object.assign(DOCUMENT_INDEX_LIMITS, savedLimits);
  documentIndexDeps.readText = savedRead;
  documentIndexDeps.readPdfText = savedPdf;
});

describe("Files search index: sync", () => {
  test("upload indexes the name and the text; the hit has highlighted segments, never HTML", async () => {
    const term = word("up");
    const id = await upload(owner, "Pricing memo.md", `# Memo\n\nThe ${term} discount ends <b>Friday</b>.`);
    const found = await find(owner, term);
    expect(ids(found)).toEqual([id]);
    const hit = found.results[0]!;
    expect(hit).toMatchObject({ name: "Pricing memo.md", is_owner: 1, owner_name: "FTS owner", mime_type: expect.stringContaining("text") });
    expect(hit.snippet.some((segment: Json) => segment.hit && segment.text.toLowerCase() === term)).toBe(true);
    expect(hit.snippet.map((segment: Json) => segment.text).join("")).toContain("<b>Friday</b>");
    expect(row(id)).toMatchObject({ body_state: "text" });
    // A prefix of the last word finds it as the user types.
    expect(ids(await find(owner, term.slice(0, 5)))).toContain(id);
  });

  test("names of files that are not text are indexed; their bytes are never read", async () => {
    const term = word("bin");
    const reads: string[] = [];
    documentIndexDeps.readText = async (document) => { reads.push(document.id); return savedRead(document); };
    const id = await upload(owner, `${term} scan.bin`, new Uint8Array([0, 1, 2, 3]), "application/octet-stream");
    expect(ids(await find(owner, term))).toEqual([id]);
    expect(row(id)).toMatchObject({ body_state: "none" });
    expect(reads).not.toContain(id);
  });

  test("rename rewrites the title at once; Bin hides, restore shows again, purge removes the row", async () => {
    const term = word("life");
    const renamed = word("ren");
    const id = await upload(owner, `${term} plan.md`, "body without the word");
    expect(ids(await find(owner, term))).toEqual([id]);

    expect((await api(owner, "PATCH", `/files/${id}`, { name: `${renamed} plan.md` })).status).toBe(200);
    // No background work needed: the rename transaction updated the title.
    expect(ids(await find(owner, renamed))).toEqual([id]);
    expect(ids(await find(owner, term))).toEqual([]);

    expect((await api(owner, "DELETE", `/files/${id}`)).status).toBe(200);
    expect(ids(await find(owner, renamed))).toEqual([]);
    expect(row(id)).not.toBeNull(); // kept for a restore

    expect((await api(owner, "POST", `/bin/document/${id}/restore`)).status).toBe(200);
    expect(ids(await find(owner, renamed))).toEqual([id]);

    expect((await api(owner, "DELETE", `/files/${id}`)).status).toBe(200);
    expect((await api(owner, "DELETE", `/bin/document/${id}`)).status).toBeLessThan(300);
    expect(row(id)).toBeNull();
    const ftsRows = (db.query("SELECT COUNT(*) AS n FROM document_fts WHERE rowid NOT IN (SELECT id FROM document_search)").get() as { n: number }).n;
    expect(ftsRows).toBe(0);
  });

  test("whiteboards stay out (they have their own index)", async () => {
    const term = word("wb");
    const board = await api(owner, "POST", "/whiteboards", { name: `${term} board` });
    expect(board.status).toBe(201);
    expect(ids(await find(owner, term))).toEqual([]);
    expect(row(board.body.whiteboard.id)).toBeNull();
  });
});

describe("Files search index: access", () => {
  test("another person's private file never appears; a shared one does, with its owner", async () => {
    const term = word("acl");
    const mine = await upload(owner, "Mine.md", `${term} mine`);
    const theirs = await upload(other, "Theirs.md", `${term} private`);
    const shared = await upload(other, "Shared.md", `${term} shared`);
    expect((await api(other, "PUT", `/files/${shared}/sharing`, { visibility: "all_users", userIds: [] })).status).toBe(200);
    const seen = await find(owner, term);
    expect(ids(seen).sort()).toEqual([mine, shared].sort());
    expect(seen.results.find((hit) => hit.id === shared)).toMatchObject({ is_owner: 0, owner_name: "FTS other" });
    expect(ids(await find(other, term)).sort()).toEqual([theirs, shared].sort());
    // Sharing ends: gone at once (the ACL is in the query, not the index).
    expect((await api(other, "PUT", `/files/${shared}/sharing`, { visibility: "private", userIds: [] })).status).toBe(200);
    expect(ids(await find(owner, term))).toEqual([mine]);
  });
});

describe("Files search index: ranking", () => {
  test("a name match outranks a text match; more mentions outrank fewer; limit and truncated", async () => {
    const term = word("rk");
    const once = await upload(owner, "Once.md", `intro ${term} and a lot of other words that dilute it ${"filler ".repeat(40)}`);
    const often = await upload(owner, "Often.md", `${term} ${term} ${term} notes`);
    const named = await upload(owner, `${term}.md`, "nothing related");
    const found = await find(owner, term);
    expect(ids(found)).toEqual([named, often, once]);
    expect(found.truncated).toBe(false);
    const top = await find(owner, term, 2);
    expect(ids(top)).toEqual([named, often]);
    expect(top.truncated).toBe(true);
  });

  test("offset reads a later page of the same ranked, access-checked hits; it is for Files only and bounded (D1727)", async () => {
    const term = word("pg");
    const named: string[] = [];
    for (let index = 0; index < 4; index += 1) named.push(await upload(owner, `${term}-${index}.md`, `${term} ${term} ${term}`));
    const textOnly = await upload(owner, "Minutes.md", `we will ${term} it`);
    const theirs = await upload(other, "Theirs.md", `${term} private`);
    const page = async (session: Session, offset: string, limit = 2) => {
      resetSearchRateLimit();
      return api(session, "GET", `/search?${new URLSearchParams({ q: term, scope: "files", limit: String(limit), offset })}`);
    };
    const all = ids(await find(owner, term, 50));
    expect(all).toHaveLength(5);
    expect(all.at(-1)).toBe(textOnly);
    expect(all).not.toContain(theirs);
    const first = await page(owner, "0");
    const second = await page(owner, "2");
    const third = await page(owner, "4");
    expect([...ids(first.body as any), ...ids(second.body as any), ...ids(third.body as any)]).toEqual(all);
    expect([first.body.truncated, second.body.truncated, third.body.truncated]).toEqual([true, true, false]);
    // The text-only file is found past the name matches; the hit carries its marked text.
    expect(third.body.results[0].snippet.some((segment: Json) => segment.hit)).toBe(true);
    // Another person's private file is never on any page.
    expect(ids((await page(other, "0", 50)).body as any)).toEqual([theirs]);
    expect((await page(owner, "5")).body).toEqual({ results: [], truncated: false });
    for (const bad of ["-1", "1.5", "x", "1001"]) expect((await page(owner, bad)).status).toBe(400);
    // D1749: "Check more matches" reads past the page's own three pages, up to offset 1,000.
    for (const deep of ["201", "1000"]) expect((await page(owner, deep)).body).toEqual({ results: [], truncated: false });
    resetSearchRateLimit();
    expect((await api(owner, "GET", `/search?${new URLSearchParams({ q: term, scope: "notes", offset: "2" })}`)).status).toBe(400);
  });

  test("the body is capped per document", async () => {
    const term = word("cap");
    DOCUMENT_INDEX_LIMITS.bodyBytes = 64;
    const id = await upload(owner, "Long.md", `${"padding ".repeat(20)} ${term}`);
    expect(ids(await find(owner, term))).toEqual([]);
    expect(row(id)).toMatchObject({ body_state: "text" });
  });
});

describe("Files search index: snippets after ranking, from bounded windows (D1701, D1708)", () => {
  const { DOCUMENT_FTS_TOKENIZE, SNIPPET_LIMITS, pageSnippets, snippetIndexRowsForTests, snippetTestHooks } = search;
  /** FTS5's snippet() over a document's whole indexed text: what the search returned before D1701. */
  const wholeTextSnippet = (id: string, ftsQuery: string) => toSegments((db.query(`SELECT snippet(document_fts, 1, char(2), char(3), '…', 16) AS marked FROM document_fts
    WHERE document_fts MATCH ? AND rowid = (SELECT id FROM document_search WHERE document_id = ?)`).get(ftsQuery, id) as { marked: string }).marked);
  const hitOf = (found: { results: Json[] }, id: string) => found.results.find((hit) => hit.id === id)!;
  const hits = (segments: Json[]) => segments.filter((segment) => segment.hit).map((segment) => (segment.text as string).toLowerCase());
  const plainText = (segments: Json[]) => segments.map((segment) => segment.text as string).join("");
  /** The snippet of `body` for the search `q`, from a scratch index row (removed again). */
  let scratchRowid = 900_000_000;
  function snip(body: string, q: string) {
    const rowid = ++scratchRowid;
    db.query("INSERT INTO document_fts (rowid, title, body) VALUES (?, '', ?)").run(rowid, body);
    try {
      return toSegments(pageSnippets(buildFtsQuery(q)!, [rowid])[0]!) as Json[];
    } finally {
      db.query("DELETE FROM document_fts WHERE rowid = ?").run(rowid);
    }
  }
  /** Filler words that no query here matches. */
  const filler = (count: number, from = 0) => Array.from({ length: count }, (_, at) => `lorem${(from + at) % 89}`).join(" ");
  const savedHook = snippetTestHooks.afterWindows;
  afterEach(() => { snippetTestHooks.afterWindows = savedHook; });

  test("a search over files with thousands of hits each stays cheap, and still sees only what the caller may list", async () => {
    // The MSG-C QA shape: ~105 KB text files of one short line repeated 6,000 times. snippet() is
    // quadratic in a file's hits (~0.35 s each here); it used to run for every matching file before
    // LIMIT, so this search cost seconds of CPU. Now: the page's rows only, each from a window.
    const term = word("qa");
    const text = (index: number) => `${term} C upload ${index}\n`.repeat(6000);
    const mine: string[] = [];
    for (let index = 0; index < 16; index += 1) mine.push(await upload(owner, `notes-${index}.txt`, text(index), "text/plain"));
    const theirs = await upload(other, "theirs.txt", text(100), "text/plain");
    const shared = await upload(other, "shared.txt", text(101), "text/plain");
    expect((await api(other, "PUT", `/files/${shared}/sharing`, { visibility: "all_users", userIds: [] })).status).toBe(200);
    const binned = await upload(owner, "binned.txt", text(102), "text/plain");
    expect((await api(owner, "DELETE", `/files/${binned}`)).status).toBe(200);
    await find(owner, term, 50); // indexed, warm

    let found: { results: Json[]; truncated: boolean } = { results: [], truncated: false };
    const cpu = await cpuMsAsync(async () => { found = await find(owner, term, 50); });
    // Before D1701 this was 17 x ~0.35 s of CPU; now about 1 ms a file. CPU time, so a loaded box does not stretch it.
    expect(cpu).toBeLessThan(1000);
    expect(ids(found).sort()).toEqual([...mine, shared].sort());
    expect(ids(found)).not.toContain(theirs);
    expect(ids(found)).not.toContain(binned);
    for (const hit of found.results) expect(hit.snippet.some((segment: Json) => segment.hit && segment.text.toLowerCase() === term)).toBe(true);
    // Uniform text: the window's snippet is the whole text's.
    expect(hitOf(found, mine[0]!).snippet).toEqual(wholeTextSnippet(mine[0]!, `"${term}"`));
    // The other person sees their own two and nothing of the owner's (no binned file either).
    expect(ids(await find(other, term, 50)).sort()).toEqual([theirs, shared].sort());
    expect(snippetIndexRowsForTests()).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("a short text gets FTS5's snippet() of its whole row, byte for byte", async () => {
    const term = word("few");
    const second = word("sec");
    const body = `Lead words here. The ${term} sits in the middle, near ${second}. ${"Tail words there. ".repeat(12)}${term} again.`;
    expect(body.length).toBeLessThanOrEqual(SNIPPET_LIMITS.windowChars);
    const id = await upload(owner, "Few.md", body);
    expect(hitOf(await find(owner, term), id).snippet).toEqual(wholeTextSnippet(id, `"${term}"`));
    expect(hitOf(await find(owner, term.slice(0, 5)), id).snippet).toEqual(wholeTextSnippet(id, `"${term.slice(0, 5)}"*`));
    expect(hitOf(await find(owner, `${term} ${second}`), id).snippet).toEqual(wholeTextSnippet(id, `"${term}" "${second}"*`));
    expect(hitOf(await find(owner, `"sits in the middle" ${term} `), id).snippet).toEqual(wholeTextSnippet(id, `"sits in the middle" "${term}"`));
  });

  test("a long text: the hit is marked for one word, a prefix, a phrase, far-apart words and a hit in the last window", () => {
    const long = (inserted: string, at: number) => `${filler(at)} ${inserted} ${filler(3000 - at, at)}`;
    const one = snip(long("needle", 1500), "needle");
    expect(hits(one)).toEqual(["needle"]);
    expect(one[0]!.text.startsWith("…")).toBe(true);
    expect(one.at(-1)!.text.endsWith("…")).toBe(true);
    expect(hits(snip(long("needle", 1500), "needl"))).toEqual(["needle"]);
    // The phrase, not its words on their own earlier on.
    const phrase = snip(`${filler(200)} quick ${filler(200, 7)} brown ${long("quick brown", 1500)}`, `"quick brown"`);
    expect(hits(phrase)).toEqual(["quick brown"]);
    // Both words in one window: both marked; 2,800 words apart: one of them.
    expect(hits(snip(long("first then second", 1500), "first second"))).toEqual(["first", "second"]);
    const apart = snip(`${filler(100)} first ${filler(2800, 100)} second ${filler(100, 3)}`, "first second");
    expect(hits(apart).length).toBe(1);
    expect(["first", "second"]).toContain(hits(apart)[0]!);
    // Only at the very end: the last window (a text as long as Files indexes, 256 KiB).
    const end = `${filler(40_000)} needle`.slice(-DOCUMENT_INDEX_LIMITS.bodyBytes);
    expect(end.length).toBeLessThanOrEqual(SNIPPET_LIMITS.scanChars);
    const last = snip(end, "needle");
    expect(hits(last)).toEqual(["needle"]);
    expect(last[0]!.text.startsWith("…")).toBe(true);
    expect(last.at(-1)!.text.endsWith("…")).toBe(false);
    // Past the first `scanChars` characters a hit is not looked for: the start, with "…" (D1721).
    const past = snip(`${filler(SNIPPET_LIMITS.scanChars / 6)} needle`, "needle");
    expect(hits(past)).toEqual([]);
    expect(plainText(past).startsWith("lorem0 lorem1")).toBe(true);
    expect(past.at(-1)!.text.endsWith("…")).toBe(true);
    // Only the name matched: the start of the text, as snippet() shows it.
    const none = snip(filler(3000), "lorem88 nothing");
    expect(hits(none)).toEqual(["lorem88"]);
    expect(plainText(snip(filler(3000), "zzzname")).startsWith("lorem0 lorem1 lorem2")).toBe(true);
  });

  test("a long text whose name has one of the words: the text's word is marked; a name-only match shows the start", async () => {
    const named = word("nm");
    const inText = word("tx");
    const id = await upload(owner, `${named} plan.txt`, `${filler(3000)} ${inText} ${filler(3000, 3)}`, "text/plain");
    const both = await find(owner, `${named} ${inText}`);
    expect(ids(both)).toEqual([id]);
    expect(hits(hitOf(both, id).snippet)).toEqual([inText]);
    const nameOnly = hitOf(await find(owner, named), id).snippet;
    expect(hits(nameOnly)).toEqual([]);
    expect(plainText(nameOnly).startsWith("lorem0 lorem1")).toBe(true);
    expect(plainText(nameOnly).endsWith("…")).toBe(true);
  });

  test("a phrase across a window cut is still found whole", () => {
    // Single-letter filler puts the phrase at every offset around the first cut (windowChars).
    const around = SNIPPET_LIMITS.windowChars;
    for (let pad = Math.floor((around - 40) / 2); pad <= Math.ceil((around + 20) / 2); pad += 1) {
      const segments = snip(`${"q ".repeat(pad)}alpha omega ${"q ".repeat(800)}`, `"alpha omega"`);
      expect({ pad, hits: hits(segments) }).toEqual({ pad, hits: ["alpha omega"] });
    }
  });

  test("Devanagari, Hangul and emoji-heavy texts: the hit is marked and the text stays well-formed", () => {
    const devanagari = snip(`${"हिंदी भाषा में परीक्षण ".repeat(400)}यह खोजशब्द है ${"हिंदी भाषा में परीक्षण ".repeat(400)}`, "खोजशब्द");
    expect(devanagari.some((segment) => segment.hit)).toBe(true);
    expect(plainText(devanagari)).toContain("खोजशब्द");
    const hangul = snip(`${"한국어 문장을 검색하는 테스트입니다 ".repeat(400)}바늘찾기 ${"한국어 문장을 검색하는 테스트입니다 ".repeat(400)}`, "바늘찾기");
    expect(hits(hangul)).toEqual(["바늘찾기"]);
    // Emoji at every alignment, and a run with no separator at all (cut inside a word, never inside a pair).
    for (let shift = 0; shift < 6; shift += 1) {
      const emoji = snip(`${"x".repeat(shift)}${"😀🎉👍🏽🇮🇳".repeat(300)} note ${"😀🎉👍🏽🇮🇳".repeat(300)}`, "note");
      expect(hits(emoji)).toEqual(["note"]);
      expect(plainText(emoji).isWellFormed()).toBe(true);
      const letters = snip(`${"x".repeat(shift)}${"𝒜".repeat(700)} needle ${"𝒜".repeat(700)}`, "needle");
      expect(hits(letters)).toEqual(["needle"]);
      expect(plainText(letters).isWellFormed()).toBe(true);
      expect(plainText(snip(`${"x".repeat(shift)}${"𝒜".repeat(700)}`, "zzzname")).isWellFormed()).toBe(true);
    }
  });

  test("phrases FTS5 reads alike are counted once: the snippet is the one for a single copy", () => {
    const body = `${filler(300)} café menu ${filler(300, 5)}`;
    expect(snip(body, "café Cafe CAFE cafe menu")).toEqual(snip(body, "café menu"));
    const short = "The café menu changes daily; the cafe opens at nine.";
    expect(snip(short, "café Café cafe")).toEqual(snip(short, "café"));
  });

  test("windows: at most one per 240 characters, none longer than a window, no gaps, whatever the text (review H1, D1715)", () => {
    const { windowChars, snapChars, overlapChars } = SNIPPET_LIMITS;
    const minAdvance = windowChars - snapChars - overlapChars;
    const size = 131_072;
    const repeat = (unit: string, chars = size) => unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars);
    const mark = "́";
    const hostile: Record<string, string> = {
      "only marks": mark.repeat(size),
      "only spaces": " ".repeat(size),
      "only astral letters": "𝒜".repeat(size / 2),
      "astral letters after one letter": `x${"𝒜".repeat(size / 2)}`,
      "one token": "a".repeat(size),
      "a letter then marks": `x${mark.repeat(size)} needle`,
      "tokens of exactly a window": repeat(`${"b".repeat(windowChars)} `),
      "tokens one longer than a window": repeat(`${"b".repeat(windowChars + 1)} `),
      "Devanagari vowel signs after spaces": repeat(`${" ".repeat(64)}${"ा".repeat(380)}`)
    };
    for (const separator of [" ", ".", "\n"]) for (const run of [1, 64, 128, 300]) for (const marks of [79, 80, 81, 330, 383]) {
      hostile[`${JSON.stringify(separator)} x ${run}, ${marks} marks`] = `${repeat(`${separator.repeat(run)}${mark.repeat(marks)}`)} needle`;
    }
    for (const [name, text] of Object.entries(hostile)) {
      const windows = search.snippetWindowsForTests(text);
      const facts = { name, count: windows.length <= Math.ceil(text.length / minAdvance) + 1, from0: windows[0]![0] === 0, toEnd: windows.at(-1)![1] === text.length, ok: true };
      windows.forEach(([start, end, lead], at) => {
        const previous = windows[at - 1];
        const fine = end - start <= windowChars && end > start && lead >= 0 && lead <= end - start
          // no gap, always forward: each window starts within the one before and at least `minAdvance` after its start
          && (!previous || (start <= previous[1] && start - previous[0] >= minAdvance))
          && text.slice(start, end).isWellFormed() && text.slice(start + lead, end).isWellFormed();
        if (!fine && facts.ok) facts.ok = false;
      });
      expect(facts).toEqual({ name, count: true, from0: true, toEnd: true, ok: true });
    }
    // A long run of marks is cut before a mark (never inside a pair); a cut word's rest is no token of its own.
    expect(hits(snip(`${"x".repeat(1000)}${mark.repeat(400)}end ${filler(10)}`, "end"))).toEqual([]);
    expect(hits(snip(`x${mark.repeat(5000)} needle ${filler(10)}`, "needle"))).toEqual(["needle"]);
  });

  test("a window is cut only where the tokenizer splits: no part of a longer word is marked (D1720)", () => {
    // unicode61 splits at the spacing vowel sign U+093E, so the token is `needlesx`; a cut inside it
    // after 380 such characters once left `need` as a token of its own at the window's end.
    const text = `${"xा".repeat(190).slice(0, 380)}needles${"xा".repeat(200)} ${filler(200)} need end`;
    const exact = snip(text, `"need"`);
    expect(hits(exact)).toEqual(["need"]);
    expect(plainText(exact)).toContain("need end");
    // As a prefix, `need` matches the token `needlesx`: the whole token is marked, not a part of it.
    expect(hits(snip(text, "need"))).toEqual(["needlesx"]);
    // Cuts follow the tokenizer both ways: a combining mark it does not fold away splits (U+0305),
    // and a symbol newer than its tables (U+20C0) is part of a word.
    for (const unit of ["x̅", "x⃀", "xा"]) {
      for (let shift = 0; shift < 4; shift += 1) {
        const body = `${"q".repeat(shift)}${unit.repeat(400).slice(0, 380)}needles${unit.repeat(200)} ${filler(200)} need end`;
        expect({ unit, shift, hits: hits(snip(body, `"need"`)) }).toEqual({ unit, shift, hits: ["need"] });
      }
    }
  });

  test("a phrase whose words are far apart or longer than the overlap: one of its words is marked, and search_documents says text (review L1, D1716)", async () => {
    // FTS5 matches a phrase across any run of separators; no window holds it whole past about 64 characters.
    for (const gap of [70, 300, 500]) {
      for (const at of [0, 17, 113, 250]) {
        const segments = snip(`${filler(40 + at)} alpha${" ".repeat(gap)}omega ${filler(400)}`, `"alpha omega"`);
        expect({ gap, at, marked: hits(segments).length > 0, all: hits(segments).every((hit) => /^(alpha\s*omega|alpha|omega)$/.test(hit)) }).toEqual({ gap, at, marked: true, all: true });
      }
    }
    const long = ["k", "m", "p"].map((letter) => letter.repeat(40));
    for (let at = 0; at < 50; at += 1) {
      const segments = snip(`${"q ".repeat(140 + at)}${long.join(" ")} ${"q ".repeat(400)}`, `"${long.join(" ")}"`);
      expect({ at, marked: hits(segments).length > 0 }).toEqual({ at, marked: true });
    }
    // The words are the tokenizer's: unicode61 splits `xाab` at its vowel sign into `x` and `ab`.
    expect(hits(snip(`${filler(60)} xाab${" ".repeat(300)}omega ${filler(400)}`, `"xाab omega"`)).length).toBeGreaterThan(0);
    const person = await createUser("FTS far words");
    const term = word("far");
    const id = await upload(person, "Far apart.txt", `${filler(300)} ${term}${".".repeat(300)}omega ${filler(300)}`, "text/plain");
    const named = await upload(person, `${term} omega.txt`, filler(600), "text/plain");
    await whenDocumentIndexIdle();
    const { invokeMcpToolForTests } = await import("../server/mcpTools");
    const { resetMcpLimits } = await import("../server/mcpRateLimit");
    const { createApiKey } = await import("../server/apiKeys");
    const key = createApiKey(person.userId, { name: "Far", surfaces: "both", grants: [{ module: "files", permission: "read", resourceKind: null, resourceId: null }], expiresInDays: 30 }).id;
    resetMcpLimits();
    const answer = JSON.parse((await invokeMcpToolForTests("search_documents", { query: `"${term} omega"` }, key)).content[0]!.text) as Json;
    const byId = Object.fromEntries(answer.results.map((hit: Json) => [hit.id, hit.matched_in]));
    expect(byId).toEqual({ [id]: ["text"], [named]: ["name"] });
    // A word of combining marks only is no token: FTS5 ignores it, and it is not a match in the text.
    resetMcpLimits();
    const marksOnly = JSON.parse((await invokeMcpToolForTests("search_documents", { query: `́́ ${term} omega` }, key)).content[0]!.text) as Json;
    expect(Object.fromEntries(marksOnly.results.map((hit: Json) => [hit.id, hit.matched_in]))).toEqual({ [id]: ["text"], [named]: ["name"] });
  });

  test("phrases FTS5 reads alike are sent to the ranked query once: the same files match (D1714)", async () => {
    expect(search.distinctFtsQuery(buildFtsQuery(`"ab" ab áb AB`)!)).toBe(`"ab" "ab"*`);
    expect(search.distinctFtsQuery(buildFtsQuery(`"a" "a a" "a a a" "a a"`)!)).toBe(`"a" "a a" "a a a"`);
    expect(search.distinctFtsQuery(buildFtsQuery("café Cafe menu")!)).toBe(`"café" "menu"*`);
    const term = word("dd");
    const files = [await upload(owner, "D1.txt", `${term} ${term} one`, "text/plain"), await upload(owner, "D2.txt", `${term} two`, "text/plain"), await upload(owner, `${term}.txt`, "three", "text/plain")];
    const once = ids(await find(owner, `${term} `)).sort();
    expect(once).toEqual([...files].sort());
    expect(ids(await find(owner, `"${term}" ${term} ${term.toUpperCase()} `)).sort()).toEqual(once);
  });

  test("the private tables are empty after a search and after an error", () => {
    expect(snip(`${filler(3000)} needle`, "needle").length).toBeGreaterThan(0);
    expect(snippetIndexRowsForTests()).toBe(0);
    snippetTestHooks.afterWindows = () => { throw new Error("stopped for the test"); };
    expect(() => snip(`${filler(3000)} needle`, "needle lorem1")).toThrow("stopped for the test");
    expect(snippetIndexRowsForTests()).toBe(0);
  });

  test("texts that made snippets cost seconds stay within a CPU budget (review M1-M3, D1708)", async () => {
    const person = await createUser("FTS budget");
    const a64 = "a".repeat(64);
    const fill = (unit: string) => unit.repeat(Math.ceil((256 * 1024) / new TextEncoder().encode(unit).byteLength));
    const cases: Array<[string, string, string]> = [
      ["QA shape", "review C upload 7\n".repeat(6000), "review"],
      // M1: combining marks unicode61 splits at (the old count found no hit and ran snippet() on the whole text).
      ["marks", fill("xाab "), "ab"],
      // M2: the phrase only after a thousand of its longest word.
      ["phrase late", `${"beta\n".repeat(1000)}${"x beta\n".repeat(36_000)}`, `"x beta"`],
      ["phrase after a word", `${"report x\n".repeat(300)}${"report done\n".repeat(6000)}`, `"report done"`],
      // M3: one giant word, repeated query words.
      ["giant word", `${a64} ${"a".repeat(262_079)}`, `${a64} ${a64} ${a64}`],
      ["repeated words", fill("ab "), `"ab" "ab" "ab" "ab" ab ab ab ab ab ab ab ab`],
      // H1 (D1715): separators then more combining marks than a cut looks back over; the hit at the end.
      // Each start in the separators was its own window after a 300-step back-off: about 0.5 s a file.
      ["separators then marks", `${fill(`${" ".repeat(64)}${"́".repeat(380)}`).slice(0, 120_000)} needle`, "needle"],
      ["a letter then marks", `x${"́".repeat(131_000)} needle`, "needle"]
    ];
    for (const [name, text] of cases) for (let copy = 0; copy < 3; copy += 1) await upload(person, `${name} ${copy}.txt`, text, "text/plain");
    const rowsOf = (names: string[]) => names.map((name) => (db.query(`SELECT s.id FROM document_search s JOIN documents d ON d.id = s.document_id
      WHERE d.owner_id = ? AND d.name = ?`).get(person.userId, name) as { id: number }).id);
    for (const [name, , q] of cases) {
      // The snippets alone (what D1708 bounds): 1-3 ms a file after, 0.07-16 s before.
      const rows = rowsOf([0, 1, 2].map((copy) => `${name} ${copy}.txt`));
      pageSnippets(buildFtsQuery(q)!, rows); // warm
      const snippets = cpuMs(() => pageSnippets(buildFtsQuery(q)!, rows));
      expect({ name, over: snippets > 150 }).toEqual({ name, over: false });
      // The whole search, stage 1 included (about 5-170 ms after; up to 48 s before).
      let found: { results: Json[]; truncated: boolean } = { results: [], truncated: false };
      const cpu = await cpuMsAsync(async () => { found = await find(person, q, 50); });
      expect({ name, over: cpu > 2000 }).toEqual({ name, over: false });
      expect(found.results.length).toBeGreaterThanOrEqual(3);
      for (const hit of found.results) expect({ name, marked: hit.snippet.some((segment: Json) => segment.hit) }).toEqual({ name, marked: true });
    }
    expect(snippetIndexRowsForTests()).toBe(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("each file's snippet is its own: two many-hit files on one page", async () => {
    const shared = word("both");
    const mineWord = word("onlya");
    const theirWord = word("onlyb");
    const a = await upload(owner, "A.txt", `${shared} ${mineWord}\n`.repeat(3000), "text/plain");
    const b = await upload(owner, "B.txt", `${shared} ${theirWord}\n`.repeat(3000), "text/plain");
    const found = await find(owner, shared);
    expect(ids(found).sort()).toEqual([a, b].sort());
    const textOf = (id: string) => plainText(hitOf(found, id).snippet);
    expect(textOf(a)).toContain(mineWord);
    expect(textOf(a)).not.toContain(theirWord);
    expect(textOf(b)).toContain(theirWord);
    expect(textOf(b)).not.toContain(mineWord);
  });

  test("search_documents with a chosen-file or chosen-folder key: out-of-scope many-hit files are absent and not counted", async () => {
    const person = await createUser("FTS key scope");
    const term = word("ks");
    const folder = async (name: string) => (await api(person, "POST", "/folders", { name })).body.folder.id as string;
    const granted = await folder("Granted");
    const otherFolder = await folder("Other");
    const many = (unique: string) => `${term} ${unique}\n`.repeat(2000);
    const uploadIn = async (folderId: string | null, name: string, unique: string) => {
      const form = new FormData();
      form.append("file", new Blob([many(unique)], { type: "text/plain" }), name);
      const response = await request(`/files${folderId ? `?folderId=${folderId}` : ""}`, { method: "POST", body: form }, person);
      expect(response.status).toBe(201);
      return ((await response.json()) as { document: { id: string } }).document.id;
    };
    const inGranted = [await uploadIn(granted, "g1.txt", "grantedone"), await uploadIn(granted, "g2.txt", "grantedtwo")];
    const elsewhere = [await uploadIn(otherFolder, "o1.txt", "otherone"), await uploadIn(otherFolder, "o2.txt", "othertwo"), await uploadIn(null, "r1.txt", "rootone")];
    await whenDocumentIndexIdle();
    const { createApiKey } = await import("../server/apiKeys");
    const { invokeMcpToolForTests } = await import("../server/mcpTools");
    const { resetMcpLimits } = await import("../server/mcpRateLimit");
    const keyOver = (kind: "document" | "folder", id: string) => createApiKey(person.userId, { name: "Scoped", surfaces: "both", grants: [{ module: "files", permission: "read", resourceKind: kind, resourceId: id }], expiresInDays: 30 }).id;
    const call = async (keyId: string, args: Record<string, unknown>) => {
      resetMcpLimits();
      const result = await invokeMcpToolForTests("search_documents", args, keyId);
      return { value: JSON.parse(result.content[0]!.text) as Json, text: result.content[0]!.text };
    };
    const byFile = keyOver("document", elsewhere[0]!);
    for (const limit of [1, 10]) {
      const answer = await call(byFile, { query: term, limit });
      expect(answer.value.results.map((hit: Json) => hit.id)).toEqual([elsewhere[0]]);
      expect(answer.value.truncated).toBe(false);
      for (const outside of ["grantedone", "grantedtwo", "othertwo", "rootone"]) expect(answer.text).not.toContain(outside);
      expect(answer.text).toContain("otherone");
    }
    const byFolder = keyOver("folder", granted);
    const first = await call(byFolder, { query: term, limit: 1 });
    expect(inGranted).toContain(first.value.results[0].id);
    expect(first.value.results.length).toBe(1);
    expect(first.value.truncated).toBe(true);
    const both = await call(byFolder, { query: term, limit: 2 });
    expect(both.value.results.map((hit: Json) => hit.id).sort()).toEqual([...inGranted].sort());
    expect(both.value.truncated).toBe(false);
    for (const outside of ["otherone", "othertwo", "rootone"]) expect(both.text).not.toContain(outside);
  });

  test("a file whose purge has started is not found, nor its text shown", async () => {
    const term = word("pg");
    const unique = word("gone");
    const id = await upload(owner, "Purging.txt", `${term} ${unique}\n`.repeat(2000), "text/plain");
    expect(ids(await find(owner, term))).toEqual([id]);
    db.query("UPDATE documents SET purge_started_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    const found = await find(owner, term);
    expect(found.results).toEqual([]);
    expect(JSON.stringify(found)).not.toContain(unique);
    expect(snippetIndexRowsForTests()).toBe(0);
  });

  test("the private tables use the tokenizer of document_fts; the limits cannot be changed at run time", () => {
    const sql = (db.query("SELECT sql FROM sqlite_master WHERE name = 'document_fts'").get() as { sql: string }).sql;
    expect(sql).toContain(`tokenize='${DOCUMENT_FTS_TOKENIZE}'`);
    expect(Object.isFrozen(SNIPPET_LIMITS)).toBe(true);
  });
});

describe("Files search index: backfill and storage", () => {
  test("a lost index is rebuilt in the background, in batches, newest first; ready only once done", async () => {
    const term = word("bf");
    const made: string[] = [];
    for (let index = 0; index < 5; index += 1) made.push(await upload(owner, `Backfill ${index}.md`, `${term} ${index}`));
    await whenDocumentIndexIdle();
    // As after migration 060: these files have no rows (the rest of the suite's files keep theirs).
    db.query("DELETE FROM document_search WHERE document_id IN (SELECT value FROM json_each(?))").run(JSON.stringify(made));
    resetDocumentIndexForTests({ ready: false });
    expect(ids(await find(owner, term))).toEqual([]);

    DOCUMENT_INDEX_LIMITS.batchDocs = 2;
    const first = await indexDocumentsOnce();
    expect(first).toMatchObject({ more: true, storageDown: false });
    expect(first.indexed + first.unreadable).toBe(2);
    expect(documentIndexReady()).toBe(false);

    DOCUMENT_INDEX_LIMITS.batchDocs = savedLimits.batchDocs;
    scheduleDocumentIndex();
    await whenDocumentIndexIdle();
    expect(documentIndexReady()).toBe(true);
    expect(ids(await find(owner, term)).sort()).toEqual([...made].sort());
    const missing = db.query(`SELECT COUNT(*) AS n FROM documents d LEFT JOIN document_search s ON s.document_id = d.id
      WHERE d.purpose = 'file' AND d.purge_started_at IS NULL AND s.id IS NULL AND NOT EXISTS (SELECT 1 FROM whiteboards w WHERE w.document_id = d.id)`).get() as { n: number };
    expect(missing.n).toBe(0);
  });

  test("storage trouble leaves the file waiting and retries; a file that fails its checks is indexed by name", async () => {
    const term = word("st");
    let down = true;
    DOCUMENT_INDEX_LIMITS.retryMs = 50;
    documentIndexDeps.readText = async (document) => {
      if (down) throw new StorageUnavailableError("down for the test", "Timeout");
      return savedRead(document);
    };
    const id = await upload(owner, "Stored.md", `${term} text`);
    await whenDocumentIndexIdle();
    expect(row(id)).toBeNull();
    down = false;
    const deadline = Date.now() + 3000;
    while (!row(id) && Date.now() < deadline) await Bun.sleep(20);
    await whenDocumentIndexIdle();
    expect(row(id)).toMatchObject({ body_state: "text" });
    expect(ids(await find(owner, term))).toEqual([id]);

    const broken = word("br");
    documentIndexDeps.readText = async () => { throw Object.assign(new Error("File content failed integrity verification"), { code: "INTERNAL" }); };
    const bad = await upload(owner, `${broken} notes.md`, `${term} hidden text`);
    await whenDocumentIndexIdle();
    expect(row(bad)).toMatchObject({ body_state: "unreadable" });
    expect(ids(await find(owner, broken))).toEqual([bad]);
    expect(ids(await find(owner, term))).toEqual([id]);
  });
});

describe("Files search index: PDF text (lane FILES, D496)", () => {
  test("a PDF's text layer is indexed; a PDF row from before PDF text is backfilled with no migration", async () => {
    const term = word("pdf");
    const id = await upload(owner, "Board minutes.pdf", makePdf([`Minutes ${term} approved`, "Next meeting"]), "application/pdf");
    const found = await find(owner, term);
    expect(ids(found)).toEqual([id]);
    expect(found.results[0]!.snippet.some((segment: Json) => segment.hit && segment.text.toLowerCase() === term)).toBe(true);
    expect(row(id)).toMatchObject({ body_state: "text" });

    // As indexed before D496: the name only, body_state 'none'. The next pass reads the text.
    db.query("UPDATE document_fts SET body = '' WHERE rowid = (SELECT id FROM document_search WHERE document_id = ?)").run(id);
    db.query("UPDATE document_search SET body_state = 'none' WHERE document_id = ?").run(id);
    expect(ids(await find(owner, term))).toEqual([]);
    scheduleDocumentIndex();
    await whenDocumentIndexIdle();
    expect(row(id)).toMatchObject({ body_state: "text" });
    expect(ids(await find(owner, term))).toEqual([id]);
  });

  test("a PDF that cannot be read is indexed by name and not retried; one over the size cap is never read", async () => {
    const broken = word("bpdf");
    const bad = await upload(owner, `${broken} scan.pdf`, "%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "application/pdf");
    await whenDocumentIndexIdle();
    expect(row(bad)).toMatchObject({ body_state: "unreadable" });
    expect(ids(await find(owner, broken))).toEqual([bad]);
    const at = (db.query("SELECT indexed_at FROM document_search WHERE document_id = ?").get(bad) as { indexed_at: string }).indexed_at;
    scheduleDocumentIndex();
    await whenDocumentIndexIdle();
    expect((db.query("SELECT indexed_at FROM document_search WHERE document_id = ?").get(bad) as { indexed_at: string }).indexed_at).toBe(at);

    const reads: string[] = [];
    documentIndexDeps.readPdfText = async (document) => { reads.push(document.id); return savedPdf(document); };
    const saved = PDF_TEXT_LIMITS.maxBytes;
    PDF_TEXT_LIMITS.maxBytes = 100;
    try {
      const big = await upload(owner, "Big.pdf", makePdf([`${word("big")} text`]), "application/pdf");
      await whenDocumentIndexIdle();
      expect(row(big)).toMatchObject({ body_state: "none" });
      expect(reads).not.toContain(big);
    } finally {
      PDF_TEXT_LIMITS.maxBytes = saved;
    }
  });
});

async function migrationsBefore(id: number) {
  const dir = join(import.meta.dir, "..", "server", "migrations");
  const found: Migration[] = [];
  for (const file of readdirSync(dir).filter((name) => /^\d{3}_.*\.ts$/.test(name))) {
    const module = await import(join(dir, file)) as Record<string, unknown>;
    for (const value of Object.values(module)) if (value && typeof value === "object" && "up" in value && "id" in value) found.push(value as Migration);
  }
  return found.filter((migration) => migration.id < id && registeredMigrationIds.includes(migration.id)).sort((a, b) => a.id - b.id);
}

describe("migration 060_document_fts", () => {
  const at = "2026-10-15T00:00:00.000Z";
  const hasTable = (database: Database, name: string) => Boolean(database.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(name));

  test("is registered after 059", () => {
    expect(registeredMigrationIds.indexOf(60)).toBe(registeredMigrationIds.indexOf(59) + 1);
  });

  test("an upgrade from 059 adds the tables and trigger; existing documents wait for the backfill; purge cascades", async () => {
    const database = new Database(":memory:", { strict: true });
    database.exec("PRAGMA foreign_keys = ON");
    database.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const migration of await migrationsBefore(60)) {
      migration.up(database);
      database.query("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(migration.id, migration.name, at);
    }
    expect(hasTable(database, "document_fts")).toBe(false);
    database.query("INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES ('u1', 'u1@example.test', 'U', 'x', ?)").run(at);
    database.query(`INSERT INTO documents (id, owner_id, folder_id, name, mime_type, preview_kind, size_bytes, sha256, purpose, created_at, updated_at)
      VALUES ('d1', 'u1', NULL, 'Plan.md', 'text/markdown', 'text', 2, ?, 'file', ?, ?)`).run("a".repeat(64), at, at);
    // 060 and every migration after it (061, report favorites).
    expect(runMigrations(database)).toBe(registeredMigrationIds.filter((id) => id >= 60).length);
    for (const name of ["document_search", "document_fts", "document_search_ad"]) expect({ name, found: hasTable(database, name) }).toEqual({ name, found: true });
    expect(database.query("SELECT COUNT(*) AS n FROM document_search").get()).toEqual({ n: 0 });

    database.query("INSERT INTO document_search (id, document_id, source_sha256, body_state, indexed_at) VALUES (7, 'd1', ?, 'text', ?)").run("a".repeat(64), at);
    database.query("INSERT INTO document_fts (rowid, title, body) VALUES (7, 'Plan.md', 'hello')").run();
    expect(() => database.query("INSERT INTO document_search (document_id, source_sha256, body_state, indexed_at) VALUES ('d1', 'x', 'odd', ?)").run(at)).toThrow();
    database.query("DELETE FROM documents WHERE id = 'd1'").run();
    expect(database.query("SELECT COUNT(*) AS n FROM document_search").get()).toEqual({ n: 0 });
    expect(database.query("SELECT COUNT(*) AS n FROM document_fts").get()).toEqual({ n: 0 });
    expect(runMigrations(database)).toBe(0);
    database.close();
  });
});
