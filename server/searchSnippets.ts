import { Database, type Statement } from "bun:sqlite";
import { db } from "./db";
import { HIT_END, HIT_START } from "./search";

/**
 * Search previews built after ranking (D1701, D1708, D1721), shared by every full-text search but
 * Messages: Files, notes (the search page, ⌘K and `search_notes`), whiteboards, collection rows,
 * forms, goals, standups and contacts.
 *
 * Each search runs in two stages. Stage 1 is the search's own ranked query, with its access
 * predicate, joins, ORDER BY and LIMIT; it selects the index rowid where it used to select FTS5's
 * `snippet()`. SQLite evaluates every selected column for every row that matches and passes the
 * access check, before ORDER BY and LIMIT, and `snippet()` costs time quadratic in the hits in a
 * text (about 0.35 s for a 105 KB file with 6,000 hits), so it ran for rows nobody would see. Stage
 * 2 (`pageTexts`) builds the previews of the rows stage 1 returned, in the same synchronous call,
 * by their index rowid: nothing here can add a row or widen access.
 *
 * FTS5's snippet() costs time quadratic in the hits in the text it is given, so it never sees more
 * than `SNIPPET_LIMITS.windowChars` characters, and the work for one preview grows with the text's
 * length only, never with its hits:
 *
 * - **Repeated phrases are dropped first.** Phrases that FTS5 reads as the same tokens (`café Cafe
 *   cafe`) would each add every hit again; one of each is kept (`distinctPhrases`).
 * - **Short texts** (at most `windowChars`): FTS5's snippet() of the row's title and text copied
 *   into a private table with the same tokenizer and columns, byte for byte what snippet() of the
 *   indexed row gives (snippet() reads only that row's hits), without asking the main index: there
 *   a lookup of one row by its rowid first merges every word a prefix starts in the whole table
 *   (about 0.3 s for a prefix of four letters that a million different words start with), once per
 *   row (D1722).
 * - **Longer texts** are cut into windows of at most `windowChars` characters, after a separator
 *   where one is near (never inside a surrogate pair), each overlapping the one before by up to
 *   `overlapChars` so a short phrase across a cut is still whole in one. The windows go into a
 *   private in-memory FTS5 table with the same tokenizer, a few at a time, and FTS5 itself picks the
 *   window: the first with every phrase of the text (those of the query that are not only in the
 *   title) within a snippet's length (`NEAR`), else the first with all of them, else the best by
 *   bm25 for any of them, else (a phrase whose words are farther apart than the overlap, about 64
 *   characters, is in no window whole) the best for any of the phrases' words. The preview is
 *   FTS5's snippet() over a window of the same size centred on that window's hits, with "…" added
 *   where the window cut the text. When the text has no hit (the title matched), the start of the
 *   text. The tables are emptied in `finally`. Windows are made in time linear in the text's length
 *   (`windowsOf`).
 * - **Only the first `scanChars` characters of a text are windowed** (D1721): a note's indexed text
 *   is not capped (a 2 MB note), so its windows would cost eight times a file's. Files texts are
 *   capped below it when indexed, so this changes nothing for Files. A longer text whose first hit
 *   is past it shows its start, as a text with no hit does.
 *
 * A long text's preview is chosen at the first place where the phrases come together, not from the
 * whole text's best-scoring words (which also counts extra hits): a text with hits all over may
 * show another part than whole-text snippet() did. Ranking, results, titles and access are unchanged.
 */
export const SNIPPET_LIMITS = Object.freeze({ windowChars: 384, overlapChars: 64, snapChars: 80, firstWindows: 8, scanChars: 262_144 });

/**
 * The tokenizer of every full-text table whose previews are built here (migrations 008, 012, 030,
 * 060, 091, 097, 100, 103); the private tables must use the same one (tests compare each table's
 * definition with it).
 */
export const SEARCH_FTS_TOKENIZE = "unicode61 remove_diacritics 2";

/** Where a search's texts are: its FTS5 table, the previewed column and its index, and the title column if any. */
export type FtsTextSource = { readonly table: string; readonly body: string; readonly bodyIndex: number; readonly title?: string };
/** How a search's previews look: words per snippet, and the hit markers (empty strings for plain text). */
export type SnippetStyle = { readonly tokens: number; readonly start: string; readonly end: string };
/** The marked previews of Files, notes, whiteboards and collection rows (16 words; segments, D35). */
export const MARKED_SNIPPETS: SnippetStyle = Object.freeze({ tokens: 16, start: HIT_START, end: HIT_END });
/** The plain previews of the module searches (forms, goals, standups, contacts: 12 words, no markers). */
export const PLAIN_MODULE_SNIPPETS: SnippetStyle = Object.freeze({ tokens: 12, start: "", end: "" });

/**
 * Test hook: runs after a long text's windows are indexed (a test throws here to check the cleanup).
 * Production code never sets it; only tests assign it, and they put the no-op back.
 */
export const snippetTestHooks = { afterWindows: () => {} };

let snippetDb: Database | null = null;
function snippetIndex() {
  if (!snippetDb) {
    snippetDb = new Database(":memory:");
    snippetDb.exec(`
      CREATE VIRTUAL TABLE snippet_windows USING fts5(body, content='', tokenize='${SEARCH_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_shown USING fts5(body, tag, tokenize='${SEARCH_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_phrases USING fts5(phrase, content='', tokenize='${SEARCH_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE snippet_phrase_tokens USING fts5vocab(snippet_phrases, 'instance');
      CREATE VIRTUAL TABLE token_probe USING fts5(body, content='', tokenize='${SEARCH_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE token_probe_tokens USING fts5vocab(token_probe, 'instance');
      CREATE VIRTUAL TABLE probe_row USING fts5(title, body, content='', tokenize='${SEARCH_FTS_TOKENIZE}');
      CREATE VIRTUAL TABLE probe_row_tokens USING fts5vocab(probe_row, 'instance');
      CREATE VIRTUAL TABLE short_row USING fts5(title, body, tokenize='${SEARCH_FTS_TOKENIZE}');`);
  }
  return snippetDb;
}
const EMPTY_TABLE = {
  windows: "INSERT INTO snippet_windows (snippet_windows) VALUES ('delete-all')",
  phrases: "INSERT INTO snippet_phrases (snippet_phrases) VALUES ('delete-all')",
  shown: "DELETE FROM snippet_shown",
  probe: "INSERT INTO probe_row (probe_row) VALUES ('delete-all')",
  short: "DELETE FROM short_row"
} as const;
/**
 * Empties the private tables (in `finally`): all of them, or only `tables` for a helper that writes
 * only those (each `delete-all` costs about 20 µs, paid per row of a page).
 */
function emptySnippetIndex(index: Database, tables: ReadonlyArray<keyof typeof EMPTY_TABLE> = Object.keys(EMPTY_TABLE) as Array<keyof typeof EMPTY_TABLE>) {
  for (const table of tables) index.run(EMPTY_TABLE[table]);
}

/** Rows left in the private tables (tests: always 0 between searches). */
export function snippetIndexRowsForTests() {
  const index = snippetIndex();
  const count = (sql: string) => (index.query(sql).get() as { n: number }).n;
  return count("SELECT COUNT(*) AS n FROM snippet_windows") + count("SELECT COUNT(*) AS n FROM snippet_shown") + count("SELECT COUNT(*) AS n FROM snippet_phrase_tokens") + count("SELECT COUNT(*) AS n FROM token_probe_tokens") + count("SELECT COUNT(*) AS n FROM probe_row_tokens") + count("SELECT COUNT(*) AS n FROM short_row");
}

/**
 * FTS5's snippet() of a short text (at most `windowChars`), as the main index gives it for the row
 * with this title and text: the row is copied into a private table with the same tokenizer and the
 * same indexed columns, so its hits, and the snippet, are the same (snippet() reads only that row).
 * Empty when the query does not match (it always does for a row stage 1 returned).
 */
function shortSnippet(title: string, body: string, query: string, style: SnippetStyle) {
  const index = snippetIndex();
  try {
    index.query("INSERT INTO short_row (rowid, title, body) VALUES (1, ?, ?)").run(title, body);
    const row = index.query(`SELECT snippet(short_row, 1, ?, ?, '…', ${style.tokens}) AS marked FROM short_row WHERE short_row MATCH ?`)
      .get(style.start, style.end, query) as { marked: string } | null;
    return row?.marked ?? "";
  } finally {
    emptySnippetIndex(index, ["short"]);
  }
}

/**
 * What FTS5 reads each phrase as (as the query builders write them: `"w1 w2"`, maybe `*`): its
 * tokens in order, by the tokenizer itself (a private contentless table and its `fts5vocab`
 * instance table), and `*` for a prefix.
 */
export function phraseTokens(phrases: string[]) {
  const index = snippetIndex();
  try {
    const insert = index.query("INSERT INTO snippet_phrases (rowid, phrase) VALUES (?, ?)");
    phrases.forEach((phrase, at) => insert.run(at + 1, phrase.replace(/^"|"\*?$/g, "")));
    const tokens = new Map<number, string[]>();
    for (const { doc, term } of index.query("SELECT doc, term FROM snippet_phrase_tokens ORDER BY doc, offset").all() as Array<{ doc: number; term: string }>) {
      tokens.set(doc, [...(tokens.get(doc) ?? []), term]);
    }
    return phrases.map((phrase, at) => ({ tokens: tokens.get(at + 1) ?? [], prefix: phrase.endsWith("*") }));
  } finally {
    emptySnippetIndex(index, ["phrases"]);
  }
}
const phraseKeys = (phrases: string[]) => phraseTokens(phrases).map(({ tokens, prefix }) => `${tokens.join(" ")}${prefix ? "*" : ""}`);

/** `phrases` without those FTS5 reads like an earlier one (the first of each is kept, in order). */
function distinctOf(phrases: string[]) {
  if (phrases.length < 2) return phrases;
  const keys = phraseKeys(phrases);
  return phrases.filter((_, at) => keys.indexOf(keys[at]!) === at);
}

/** The phrases of an FTS5 query as the query builders write it (`"w1 w2"`, maybe `*`, space-separated). */
export const queryPhrases = (query: string) => query.match(/"[^"]*"\*?/g) ?? [];

/** The query's phrases, one per distinct token list. */
const distinctPhrases = (query: string) => distinctOf(queryPhrases(query));

/**
 * `buildFtsQuery`'s output without phrases FTS5 reads like an earlier one (D1714): `"ab" "áb" "AB"`
 * becomes `"ab"`. The phrases are AND-ed, so the same rows match; the ranked query (stage 1) no
 * longer reads every hit once per copy. bm25 adds one score per phrase, so a query that repeated a
 * word weighs that word less against its other words than before (the order of such results can
 * change; which rows match cannot). Files search only.
 */
export const distinctFtsQuery = (query: string) => distinctPhrases(query).join(" ");

/**
 * The phrases' tokens as phrases of their own (`"w1 w2"*` → `"w1"`, `"w2"*`), each once. The tokens
 * are the tokenizer's own (folded, and split where unicode61 splits a word at a mark), so each is
 * one token again; they hold only token characters, never a quote.
 */
function wordsOf(phrases: string[]) {
  const words = phraseTokens(phrases).flatMap(({ tokens, prefix }) => tokens.map((token, at) => `"${token}"${prefix && at === tokens.length - 1 ? "*" : ""}`));
  return words.filter((word, at) => words.indexOf(word) === at);
}

/** The phrases a short text (a title) has, by FTS5 in the private table. */
function phrasesIn(text: string, phrases: string[]) {
  if (text === "" || phrases.length === 0) return new Set<string>();
  const index = snippetIndex();
  try {
    index.query("INSERT INTO snippet_shown (rowid, body, tag) VALUES (1, ?, '')").run(text);
    const has = index.query("SELECT 1 AS found FROM snippet_shown WHERE snippet_shown MATCH ?");
    return new Set(phrases.filter((phrase) => has.get(`body : (${phrase})`)));
  } finally {
    emptySnippetIndex(index, ["shown"]);
  }
}

/**
 * `text` (a title) with every phrase of `query` marked, as FTS5's highlight() marks that column of
 * a row the query matched: the instances of each phrase in it, found by the same tokenizer in the
 * private table (D1722). Used where the main index is not asked for the title's highlight.
 */
export function highlightPhrases(text: string, query: string, start: string, end: string) {
  const all = queryPhrases(query);
  const keys = phraseKeys(all);
  const phrases = all.filter((_, at) => keys[at] !== "" && keys[at] !== "*");
  if (text === "" || phrases.length === 0) return text;
  const index = snippetIndex();
  try {
    index.query("INSERT INTO snippet_shown (rowid, body, tag) VALUES (1, ?, '')").run(text);
    const row = index.query("SELECT highlight(snippet_shown, 0, ?, ?) AS marked FROM snippet_shown WHERE snippet_shown MATCH ?")
      .get(start, end, `body : (${phrases.join(" OR ")})`) as { marked: string } | null;
    return row?.marked ?? text;
  } finally {
    emptySnippetIndex(index, ["shown"]);
  }
}

/**
 * Whether an index row with this title and text matches `query`, decided by FTS5 in a private
 * table with the same tokenizer (the main index's MATCH reads every position of the query's words
 * in the whole table first, D1722): the work is the row's own text, whatever the index holds.
 */
export function textMatches(query: string, title: string, body: string) {
  const index = snippetIndex();
  try {
    index.query("INSERT INTO probe_row (rowid, title, body) VALUES (1, ?, ?)").run(title, body);
    return Boolean(index.query("SELECT 1 AS found FROM probe_row WHERE probe_row MATCH ?").get(query));
  } finally {
    emptySnippetIndex(index, ["probe"]);
  }
}

const markOrLowSurrogate = /[\p{M}\uDC00-\uDFFF]/u;
/**
 * Each code point's class, tested once (bit 1: known, 2: a separator, 4: a mark, or a lone low
 * surrogate): the window scans test every character they read. 1.1 MB, filled as characters are met.
 *
 * A separator is what the tokenizer itself splits a word at (D1720): each code point of a block of
 * 256 is put between two letters (`q·q`) in a private table, and two tokens mean it splits. So the
 * cuts agree with the index whatever Unicode version either side knows: a spacing vowel sign
 * (U+093E) or a combining mark unicode61 does not fold away splits a word there, and a symbol newer
 * than SQLite's tables is part of one. About half a millisecond per block, once per process.
 */
const codeClass = new Uint8Array(0x110000);
function probeBlock(code: number) {
  const base = code & ~0xff;
  const index = snippetIndex();
  const separators = new Set<number>();
  if (base < 0xd800 || base >= 0xe000) {
    try {
      const insert = index.query("INSERT INTO token_probe (rowid, body) VALUES (?, ?)");
      index.transaction(() => {
        for (let point = base; point < base + 0x100; point += 1) insert.run(point + 1, `q${String.fromCodePoint(point)}q`);
      })();
      for (const { doc } of index.query("SELECT doc FROM token_probe_tokens GROUP BY doc HAVING COUNT(*) > 1").all() as Array<{ doc: number }>) separators.add(doc - 1);
    } finally {
      index.run("INSERT INTO token_probe (token_probe) VALUES ('delete-all')");
    }
  }
  for (let point = base; point < base + 0x100; point += 1) {
    codeClass[point] = 1 | (separators.has(point) ? 2 : 0) | (markOrLowSurrogate.test(String.fromCodePoint(point)) ? 4 : 0);
  }
}
function classOf(code: number) {
  if (codeClass[code] === 0) probeBlock(code);
  return codeClass[code]!;
}
const isMarkOrLowSurrogate = (text: string, at: number) => (classOf(text.charCodeAt(at)) & 4) !== 0;
/**
 * Whether `text` may be cut at `at`: the ends, or just after a separator (a character the tokenizer
 * never puts in a token: `classOf`), never between a surrogate pair's halves.
 */
function cutsAt(text: string, at: number) {
  if (at <= 0 || at >= text.length) return true;
  const code = text.charCodeAt(at - 1);
  if (code < 0x80) return !((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122));
  if (code >= 0xd800 && code < 0xdc00) return false;
  if (code < 0xdc00 || code >= 0xe000) return (classOf(code) & 2) !== 0;
  // A low surrogate: the character is the pair (a lone half is no separator).
  const high = text.charCodeAt(at - 2);
  return high >= 0xd800 && high < 0xdc00 && (classOf(text.codePointAt(at - 2)!) & 2) !== 0;
}
function firstCut(text: string, from: number, to: number) {
  for (let at = from; at <= to; at += 1) if (cutsAt(text, at)) return at;
  return -1;
}
function lastCut(text: string, from: number, to: number) {
  for (let at = to; at >= from; at -= 1) if (cutsAt(text, at)) return at;
  return -1;
}

/**
 * A window of a long text: `[start, end, lead]`. `lead` characters at its start continue a word the
 * window before cut (no separator in its last `snapChars`); they are indexed as spaces, so the rest
 * of a cut word is never a token of its own (`maskedWindow`).
 */
type Window = readonly [start: number, end: number, lead: number];

/**
 * The windows of a long text, in order, covering it without gaps. A text of n characters gets at
 * most ⌈n / 240⌉ + 1 windows, and making each reads at most about 2 × `windowChars` characters, so
 * the work is linear in n whatever the text holds (D1715, review H1). Why:
 *
 * - every window is at most `windowChars` long: its end is the last cut (just after a separator) in
 *   its last `snapChars`, else `start + windowChars` backed off over combining marks and low
 *   surrogates by at most `snapChars` (a longer run of marks is not a word anyone searches for, so
 *   it is then cut before a mark), and the one step back that keeps a surrogate pair whole only
 *   happens when that back-off did not move (the back-off itself stops on no low surrogate). So
 *   `end ≥ start + windowChars − snapChars`;
 * - the next window starts at the first cut in the last `overlapChars` before that end (the end is
 *   one, so one is found), or at the end itself when the cut was inside a word: never before
 *   `end − overlapChars` and never after `end`. So windows leave no gap, and every window but the
 *   last starts at least `windowChars − snapChars − overlapChars` (240) characters after the one
 *   before: at most ⌈n / 240⌉ + 1 windows;
 * - each scan reads characters of its own window only: the end (at most `snapChars` + 1 each way),
 *   the overlap (at most `overlapChars` + 1) and the lead (at most the window). Character classes
 *   are looked up in a table filled once per code point, so no regular expression runs per character.
 *
 * Before D1715 a run of more combining marks than the cut looks back over, after separators, made
 * every position of the separator run its own window after a 300-step back-off (16,000–19,000
 * windows, about 0.5 s for one 256 KiB file).
 */
function* windowsOf(text: string): Generator<Window> {
  const { windowChars, overlapChars, snapChars } = SNIPPET_LIMITS;
  let start = 0;
  for (;;) {
    const limit = start + windowChars;
    let end = text.length;
    if (limit < text.length) {
      end = lastCut(text, limit - snapChars, limit);
      if (end < 0) {
        // No separator near: cut inside the token (its piece here is `snapChars` token characters,
        // longer than any query word), before its combining marks where they are fewer than `snapChars`.
        end = limit;
        while (end > limit - snapChars && isMarkOrLowSurrogate(text, end)) end -= 1;
        if (end === limit - snapChars && isMarkOrLowSurrogate(text, end)) end = limit;
        const low = text.charCodeAt(end);
        const high = text.charCodeAt(end - 1);
        if (low >= 0xdc00 && low < 0xe000 && high >= 0xd800 && high < 0xdc00) end -= 1;
      }
    }
    const firstSeparator = firstCut(text, start, end);
    yield [start, end, (firstSeparator < 0 ? end : firstSeparator) - start];
    if (end === text.length) return;
    start = cutsAt(text, end) ? firstCut(text, Math.max(start + 1, end - overlapChars), end) : end;
  }
}

/** A window's text as indexed: its lead (the rest of a word cut before it) as spaces, the same length. */
const maskedWindow = (text: string, [start, end, lead]: Window) => (lead === 0 ? text.slice(start, end) : " ".repeat(lead) + text.slice(start + lead, end));

/** The windows of `text` (tests: the bound and the coverage). */
export const snippetWindowsForTests = (text: string) => [...windowsOf(text)];

/** A window of at most `windowChars` around [from, to) (a window's hits), cut after separators. */
function centredWindow(text: string, from: number, to: number) {
  const size = SNIPPET_LIMITS.windowChars;
  const lo = Math.max(0, Math.min(Math.floor((from + to - size) / 2), text.length - size));
  const hi = Math.min(text.length, lo + size);
  const start = lo >= from ? from : firstCut(text, lo, from);
  const end = hi <= to ? to : lastCut(text, to, hi);
  return [start < 0 ? from : start, end < 0 ? to : end] as const;
}

const highlighted = (index: Database, query: string) => (index.query("SELECT highlight(snippet_shown, 0, ?, ?) AS marked FROM snippet_shown WHERE snippet_shown MATCH ?")
  .get(HIT_START, HIT_END, query) as { marked: string } | null)?.marked ?? null;
const snippeted = (index: Database, query: string, style: SnippetStyle) => (index.query(`SELECT snippet(snippet_shown, 0, ?, ?, '…', ${style.tokens}) AS marked FROM snippet_shown WHERE snippet_shown MATCH ?`)
  .get(style.start, style.end, query) as { marked: string } | null)?.marked ?? null;

/**
 * FTS5's snippet() of a long text, from one window (see `SNIPPET_LIMITS`). `words`: the phrases'
 * words on their own, for a text where no window holds a whole phrase (its words far apart).
 * `more`: the text goes on past `text` (only its first `scanChars` were read).
 */
function windowSnippet(text: string, phrases: string[], words: string[], style: SnippetStyle, more: boolean) {
  const index = snippetIndex();
  const show = (body: string, tag = "") => {
    index.run("DELETE FROM snippet_shown");
    index.query("INSERT INTO snippet_shown (rowid, body, tag) VALUES (1, ?, ?)").run(body, tag);
  };
  try {
    const windows: Window[] = [];
    const source = windowsOf(text);
    const insert = index.query("INSERT INTO snippet_windows (rowid, body) VALUES (?, ?)");
    const indexMore = (count: number) => index.transaction(() => {
      for (let added = 0; added < count; added += 1) {
        const next = source.next();
        if (next.done) return;
        windows.push(next.value);
        insert.run(windows.length, maskedWindow(text, next.value));
      }
    })();
    // The first window with every phrase within a snippet's length (as snippet() prefers), else with
    // every phrase, else the best window by bm25 for any phrase. Windows are indexed a few at a time,
    // doubling: a text with an early hit is not indexed to its end.
    const firstWith = index.query("SELECT rowid FROM snippet_windows WHERE snippet_windows MATCH ? AND rowid > ? ORDER BY rowid LIMIT 1");
    const all = phrases.join(" ");
    const wordCount = phrases.reduce((sum, phrase) => sum + phrase.split(" ").length, 0);
    let query = phrases.length > 1 ? `NEAR(${all}, ${Math.max(0, style.tokens - wordCount)})` : all;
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
    const best = index.query("SELECT rowid FROM snippet_windows WHERE snippet_windows MATCH ? ORDER BY rank, rowid LIMIT 1");
    if (!chosen && phrases.length > 1) chosen = best.get((query = phrases.join(" OR "))) as { rowid: number } | null;
    // No window holds a whole phrase (its words farther apart than a window's overlap): the best
    // window for any of its words, so the preview still shows and marks one (D1716, review L1).
    if (!chosen && words.length > 0 && words.join(" OR ") !== query) chosen = best.get((query = words.join(" OR "))) as { rowid: number } | null;
    // The window is centred on the hits that chose it; the snippet marks every phrase in it.
    const inBody = `body : (${query})`;
    const marks = `body : (${query.startsWith("NEAR(") ? all : query})`;
    let [start, end] = windows[0]!;
    let result: string | null = null;
    if (chosen) {
      const window = windows[chosen.rowid - 1]!;
      [start, end] = window;
      show(maskedWindow(text, window));
      const hits = highlighted(index, inBody) ?? "";
      const first = hits.indexOf(HIT_START);
      const last = hits.lastIndexOf(HIT_END);
      if (first >= 0 && last > first) {
        // Text offsets: the markers before a place are not part of the text.
        const markers = (hits.slice(0, last).match(/[\u0002\u0003]/g) ?? []).length;
        [start, end] = centredWindow(text, start + first, start + last - markers);
        show(text.slice(start, end));
      }
      // As on a whole row, snippet() may mark nothing where a long phrase overlaps itself (`"a a a a"` in "a a a a a …").
      result = snippeted(index, marks, style);
    }
    if (result === null) {
      // No hit in any window (only the title matched): the start of the text, as snippet() shows it.
      [start, end] = windows[0]!;
      show(text.slice(start, end), "start");
      result = snippeted(index, "tag : start", style) ?? "";
    }
    if (start > 0 && !result.startsWith("…")) result = `…${result}`;
    if ((end < text.length || more) && !result.endsWith("…")) result = `${result}…`;
    return result;
  } finally {
    emptySnippetIndex(index);
  }
}

const sourceStatements = new Map<string, Statement>();
/** A row's title and its text's first `scanChars` + 1 characters, from the table's own content (no MATCH). */
function textOfStatement(source: FtsTextSource) {
  let statement = sourceStatements.get(source.table);
  if (!statement) {
    const { table, body, title } = source;
    statement = db.query(`SELECT ${title ?? "''"} AS title, substr(${body}, 1, ${SNIPPET_LIMITS.scanChars + 1}) AS body FROM ${table} WHERE rowid = ?`);
    sourceStatements.set(table, statement);
  }
  return statement;
}

/**
 * The previews of `rowids` (index rows stage 1 returned, in its order) for the FTS5 query `query`
 * (the one stage 1 ran), and whether each row matched through its text (`inText`: a phrase of the
 * query is in the text, whether or not the preview could mark it; D1716). Only these rows' own
 * title and text are read, by rowid; every match is made in the private tables, never by the main
 * index (D1722). A phrase also in the title is looked for in the text read (the first `scanChars`
 * characters: a Files text is never longer).
 *
 * `shortQuery`: the query a short text's snippet() runs with: `"query"` (the default) is byte for
 * byte what stage 1's whole-row snippet() gave; `"distinct"` drops repeated phrases and phrases with
 * no token first (Files, whose stage 1 already sends repeated phrases once, D1714).
 */
export function pageTexts(source: FtsTextSource, query: string, rowids: number[], style: SnippetStyle = MARKED_SNIPPETS, options: { shortQuery?: "query" | "distinct" } = {}) {
  if (rowids.length === 0) return [];
  const textOf = textOfStatement(source);
  // A phrase with no token (only marks) matches nothing and is ignored next to others by FTS5: it is
  // in no title and no text, so it must not count as a phrase of the text.
  const distinctAll = distinctPhrases(query);
  const keys = phraseKeys(distinctAll);
  const phrases = distinctAll.filter((_, at) => keys[at] !== "" && keys[at] !== "*");
  const shortQuery = options.shortQuery === "distinct" ? phrases.join(" ") || query : query;
  let words: string[] | null = null;
  return rowids.map((rowid) => {
    const row = (textOf.get(rowid) as { title: string | null; body: string | null } | null) ?? { title: "", body: "" };
    const title = row.title ?? "";
    let body = row.body ?? "";
    // The phrases the text has: the row matched, so a phrase not in the title is in the text; one in
    // the title is looked for in the text too (only then: that reads the text once more).
    const inTitle = source.title ? phrasesIn(title, phrases) : new Set<string>();
    const alsoInText = inTitle.size > 0 ? phrasesIn(body, [...inTitle]) : new Set<string>();
    const textPhrases = phrases.filter((phrase) => !inTitle.has(phrase) || alsoInText.has(phrase));
    const inText = textPhrases.length > 0;
    if (body.length > SNIPPET_LIMITS.windowChars) {
      // Read one character past `scanChars` code points: when it is there, the text goes on. The
      // windows then end at the last separator before the cut, so no part of a word is indexed.
      const scan = SNIPPET_LIMITS.scanChars;
      const codePoints = body.length <= scan ? body.length : [...body].length;
      const more = codePoints > scan;
      if (more) {
        const last = body.charCodeAt(body.length - 1);
        const kept = body.slice(0, body.length - (last >= 0xdc00 && last < 0xe000 && body.length > 1 ? 2 : 1));
        const at = lastCut(kept, Math.max(0, kept.length - SNIPPET_LIMITS.snapChars), kept.length);
        body = at > 0 ? kept.slice(0, at) : kept;
      }
      words ??= wordsOf(phrases);
      return { marked: windowSnippet(body, textPhrases, inText ? words : [], style, more), inText };
    }
    return { marked: shortSnippet(title, body, shortQuery, style), inText };
  });
}

/** The previews of `rowids` for `query` (see `pageTexts`). */
export const pageSnippets = (source: FtsTextSource, query: string, rowids: number[], style: SnippetStyle = MARKED_SNIPPETS, options: { shortQuery?: "query" | "distinct" } = {}) =>
  pageTexts(source, query, rowids, style, options).map((row) => row.marked);
