import { db } from "./db";
import { HIT_END, HIT_START } from "./search";
import { highlightPhrases, phraseTokens, queryPhrases, textMatches, type FtsTextSource } from "./searchSnippets";

/**
 * A bound on the ranked query of every full-text search but Messages (D1722, T860).
 *
 * Stage 1 of a search (its ranked, access-checked MATCH) costs work in proportion to the positions
 * of the query's words in the index: FTS5 reads every position of every phrase's words in each row
 * that has them, to match, again for bm25's document frequencies (over the whole table, before any
 * access check), and again for bm25 and the title's highlight; a prefix that the index keeps no
 * prefix entries for (one letter, or four and more) first merges the positions of every word it
 * starts, in the whole table, for each statement. Ordinary words have a few positions per text; a
 * text of one word repeated has hundreds of thousands, so 1,000 such files cost tens of seconds of
 * CPU, and bun:sqlite blocks the server meanwhile. SQLite cannot be interrupted from JavaScript
 * (bun:sqlite has no progress handler or interrupt; a worker's statement keeps running after
 * `terminate()`), so the work is bounded before it starts:
 *
 * - **The gate** (`positionsWithin`) counts the positions the query's words have in the index, each
 *   word once per place it holds in the query, a prefix by every word it starts, from FTS5's own
 *   vocabulary (an `fts5vocab` instance table in the connection's temp schema), and stops at
 *   `positions`: it reads at most `positions` + one vocabulary entry per word (measured: 80 ns an
 *   entry for one word, up to 240 ns for a prefix over a million different words, so at most about
 *   0.25 s; under 10 ms for words with fewer than 100,000 positions).
 * - **Within the budget** the search runs its ranked query unchanged: the same results as before.
 *   Its work is in the same positions (measured: 17-35 ns a counted position, about 0.07 s at most).
 * - **Over it** (`boundedRows`) the main index is not asked to match at all. The search lists the
 *   newest items the person can read (its own access predicate, newest first, at most
 *   `candidates`), takes them a few at a time, runs its own query for those rows with the MATCH
 *   replaced by the rowids (every other condition, access included, unchanged), and matches each
 *   row's own title and text in a private table with the same tokenizer (`textMatches`): the work
 *   is the rows' own texts, whatever else the index holds. It stops when a page is full, the
 *   candidates run out, or `budgetMs` have passed since the search began (the gate's time
 *   included). A batch holds as many candidates as fit the time left by a cost estimate from each
 *   row's token count (FTS5's `docsize`), at least one, so the last batch overruns the budget by at
 *   most one row (measured: at most 34 ms for a 256 KiB text, 260 ms for a 2 MB note). The title is highlighted from its text
 *   (`highlightPhrases`). The results are the newest matching items among those checked;
 *   `truncated` is true unless every readable item was checked.
 */
export const SEARCH_BOUND = Object.freeze({ positions: 1_000_000, candidates: 400, budgetMs: 250, maxBatch: 64 });

/**
 * The batch estimate: reading and tokenizing a row (per token) and matching it (per token and
 * place of a query word), plus a fixed cost per row. Measured on dense texts and doubled.
 */
const PROBE_NS_PER_TOKEN = 120;
const PROBE_NS_PER_POSITION = 15;
const PROBE_MS_PER_ROW = 0.05;

const vocabularies = new Set<string>();
/** The table's vocabulary, one row per position (created once per connection, in the temp schema). */
function vocabulary(table: string) {
  const name = `${table}_positions`;
  if (!vocabularies.has(table)) {
    if (!/^[a-z_]+$/.test(table)) throw new Error("Invalid full-text table");
    db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.${name} USING fts5vocab(main, ${table}, 'instance')`);
    vocabularies.add(table);
  }
  return name;
}

/** The highest code point: every term that starts with a prefix sorts at or before prefix + it. */
const LAST = String.fromCodePoint(0x10ffff);

/** The query's words, each with the number of places it holds in the query (a prefix word apart). */
function queryWords(query: string) {
  const weights = new Map<string, { term: string; prefix: boolean; weight: number }>();
  for (const { tokens, prefix } of phraseTokens(queryPhrases(query))) {
    tokens.forEach((term, at) => {
      const isPrefix = prefix && at === tokens.length - 1;
      const key = `${term}${isPrefix ? "*" : ""}`;
      const entry = weights.get(key) ?? { term, prefix: isPrefix, weight: 0 };
      entry.weight += 1;
      weights.set(key, entry);
    });
  }
  return [...weights.values()];
}

/**
 * Whether the positions of `query`'s words in `table` (each word counted once per place it holds
 * in the query: `"a a"` counts every `a` twice) are at most `budget`. Reads at most `budget` + one
 * vocabulary entry per word: each word is counted only up to the room the budget has left.
 */
export function positionsWithin(table: string, query: string, budget = SEARCH_BOUND.positions) {
  const name = vocabulary(table);
  const exact = db.query(`SELECT count(*) AS n FROM (SELECT 1 FROM temp.${name} WHERE term = ? LIMIT ?)`);
  const range = db.query(`SELECT count(*) AS n FROM (SELECT 1 FROM temp.${name} WHERE term >= ? AND term <= ? LIMIT ?)`);
  let used = 0;
  for (const { term, prefix, weight } of queryWords(query)) {
    // Room for this word's positions, plus one: finding that many means over the budget.
    const room = Math.floor((budget - used) / weight) + 1;
    used += ((prefix ? range.get(term, `${term}${LAST}`, room) : exact.get(term, room)) as { n: number }).n * weight;
    if (used > budget) return false;
  }
  return true;
}

/** The query's word places (the probe estimate multiplies a row's tokens by it). */
const wordPlaces = (query: string) => queryWords(query).reduce((sum, word) => sum + word.weight, 0);

/** Each row's token count from FTS5's `docsize` shadow table (a varint per column). */
function tokenCounts(table: string, rowids: number[]) {
  const counts = new Map<number, number>();
  const rows = db.query(`SELECT id, sz FROM ${table}_docsize WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rowids)) as Array<{ id: number; sz: Uint8Array }>;
  for (const { id, sz } of rows) {
    let total = 0;
    let value = 0;
    for (const byte of sz) {
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) { total += value; value = 0; }
    }
    counts.set(id, total);
  }
  return counts;
}

/**
 * Test hook: the bound's numbers for one test (production never sets `override`), and the last
 * search's path and stage-1 wall time (the gate included).
 */
export const searchBoundForTests = { override: null as null | Partial<typeof SEARCH_BOUND>, lastPath: "" as "" | "ranked" | "probed", lastMs: 0 };
const bound = () => ({ ...SEARCH_BOUND, ...(searchBoundForTests.override ?? {}) });

/**
 * A search's stage-1 rows under the bound. `ranked` runs the search's ranked query as it always did
 * (it applies `limit` and `offset` itself). Over the budget: `candidates(count)` gives the index
 * rowids of up to `count` items the person can read, newest first, and `probe(rowids)` runs the
 * search's own query for those rows with the MATCH replaced by the rowids (its access predicate
 * included), with the plain title in `title_marked`; each row's text (`source`) is then matched
 * here, and the title marked for the rows returned. Returns up to `limit` rows after `offset`, and
 * whether every readable item was checked (`complete`; always for a ranked query).
 */
export function boundedRows<Row extends { fts_rowid: number; title_marked?: string }>(spec: {
  source: FtsTextSource; query: string; limit: number; offset?: number;
  ranked: () => Row[]; candidates: (count: number) => number[]; probe: (rowids: number[]) => Row[];
}): { rows: Row[]; complete: boolean; ranked: boolean } {
  const { positions, candidates: most, budgetMs, maxBatch } = bound();
  const { table, title, body } = spec.source;
  const started = performance.now();
  if (positionsWithin(table, spec.query, positions)) {
    searchBoundForTests.lastPath = "ranked";
    const rows = spec.ranked();
    searchBoundForTests.lastMs = performance.now() - started;
    return { rows, complete: true, ranked: true };
  }
  searchBoundForTests.lastPath = "probed";
  const offset = spec.offset ?? 0;
  const wanted = offset + spec.limit;
  const ids = spec.candidates(most);
  const tokens = tokenCounts(table, ids);
  const places = wordPlaces(spec.query);
  const estimate = (rowid: number) => PROBE_MS_PER_ROW + ((tokens.get(rowid) ?? 0) * (PROBE_NS_PER_TOKEN + places * PROBE_NS_PER_POSITION)) / 1e6;
  const textOf = db.query(`SELECT ${title ?? "''"} AS title, ${body} AS body FROM ${table} WHERE rowid = ?`);
  const found: Row[] = [];
  let checked = 0;
  const timeLeft = () => budgetMs - (performance.now() - started);
  // The first batch runs even when the gate used the budget up, so a search checks at least one item.
  for (let left = timeLeft(); checked < ids.length && found.length < wanted && (left > 0 || checked === 0); left = timeLeft()) {
    // As many as fit the time left by the estimate, at least one.
    let cost = estimate(ids[checked]!);
    let end = checked + 1;
    while (end < ids.length && end - checked < maxBatch && cost + estimate(ids[end]!) <= left) cost += estimate(ids[end++]!);
    const batch = ids.slice(checked, end);
    checked = end;
    const order = new Map(batch.map((rowid, at) => [rowid, at]));
    for (const row of spec.probe(batch).sort((a, b) => order.get(a.fts_rowid)! - order.get(b.fts_rowid)!)) {
      const text = textOf.get(row.fts_rowid) as { title: string | null; body: string | null } | null;
      if (text && textMatches(spec.query, text.title ?? "", text.body ?? "")) found.push(row);
    }
  }
  const rows = found.slice(offset, wanted);
  for (const row of rows) if (row.title_marked !== undefined) row.title_marked = highlightPhrases(row.title_marked, spec.query, HIT_START, HIT_END);
  searchBoundForTests.lastMs = performance.now() - started;
  return { rows, complete: ids.length < most && checked === ids.length, ranked: false };
}
