import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, type Json } from "./support/messagesKit";
import { HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { searchRows, indexMessage, matchQuery, pageSnippets } = await import("../server/messages/search");
const { parseSearch, resolveOperators } = await import("../server/messages/operators");

/**
 * MSG-F (D1602, D1721's two stages applied to Messages): the ranked, access-checked search selects no
 * snippet; the page's snippets are built afterwards, by `seq`, from each row's indexed text in a private
 * FTS5 table. The oracle is what the ranked query used to select for the row: the main index's
 * `snippet(message_fts, -1, '', '', '…', 12)` for the row matched by the same query. Paged to the end,
 * every hit's snippet is byte for byte the oracle's, for words, operators, `has:pin` and file-name hits.
 */

let alice: Session;
let bob: Session;
let big: Json;
const tag = Math.random().toString(36).slice(2, 7);
const word = `sn${tag}`;
// Every word is this file's own, so the shared test database's other messages never match (paging to
// the end and the oracle's MATCH stay small however many messages other files have indexed).
const [alpha, beta, release, plan, cafe, budget, report] = ["al", "be", "rl", "pl", "cf", "bg", "rp"].map((head) => `${head}${tag}`);

beforeAll(async () => {
  alice = await person("Snippet Alice");
  bob = await person("Snippet Bob");
  big = await newChannel(alice);
  const secret = await newChannel(alice, { kind: "private" });
  await api(alice, "POST", `/messages/channels/${big.id}/members`, { userIds: [bob.userId] });
  const COUNT = 600;
  const top = (db.query("UPDATE message_seq SET value = value + ? WHERE id = 1 RETURNING value").get(COUNT) as { value: number }).value;
  const at = new Date().toISOString();
  // Long texts with many hits (and a phrase split across them), short ones, file names only.
  const long = Array.from({ length: 300 }, (_, index) => `${word}${index % 3 ? "" : "x"} ${alpha} ${beta} ${cafe}é ${release}`).join(" ");
  db.transaction(() => {
    const insert = db.query("INSERT INTO messages (id, seq, channel_id, thread_root_id, author_kind, author_user_id, body_md, text_fallback, created_at, has_link, reply_count) VALUES (?, ?, ?, NULL, 'user', ?, ?, ?, ?, 0, 0)");
    const pin = db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)");
    for (let n = 0; n < COUNT; n += 1) {
      const id = Bun.randomUUIDv7();
      const seq = top - COUNT + 1 + n;
      const room = n % 4 === 3 ? secret.id : big.id;
      const text = n % 40 === 0 ? long : n % 9 === 0 ? "" : n % 7 === 0 ? `note ${word} number ${n} ${release} ${plan}, ${cafe.toUpperCase()}E` : `plain words ${n} ${release}`;
      insert.run(id, seq, room, n % 2 ? alice.userId : bob.userId, text, text, at);
      indexMessage(seq, text, true);
      if (n % 9 === 0) db.query("UPDATE message_fts SET files = ? WHERE rowid = ?").run(`${word}-${report}-${n}.pdf ${budget} ${cafe}é.csv`, seq);
      if (n % 30 === 0) pin.run(room, id, alice.userId, at);
    }
  })();
}, HEAVY_TEST_TIMEOUT_MS);

const oracle = (match: string, seq: number) =>
  (db.query("SELECT snippet(message_fts, -1, '', '', '…', 12) AS snippet FROM message_fts WHERE message_fts MATCH ? AND rowid = ?").get(match, seq) as { snippet: string } | null)?.snippet ?? null;

function pageThrough(userId: string, q: string) {
  const parsed = parseSearch(q);
  const operators = parsed.any ? resolveOperators(userId, parsed) : undefined;
  const hits: Array<{ seq: number; snippet: string }> = [];
  let before: number | null = null;
  for (let pages = 0; pages < 500; pages += 1) {
    const page = searchRows({ userId, q: parsed.words, limit: 20, before, operators });
    hits.push(...page.rows.map((row) => ({ seq: row.seq, snippet: row.snippet })));
    if (page.next === null) break;
    before = page.next;
  }
  return { hits, match: matchQuery(parsed.words) };
}

describe("snippets after ranking (D1602)", () => {
  test("every hit's snippet is the main index's, byte for byte: words, prefixes, operators, has:pin, file names", () => {
    const queries = [word, `${word}x`, `${word} ${release}`, `${release} ${plan}`, `${cafe}e`, budget, report, `${alpha} ${beta}`, `has:pin ${word}`, `has:pin ${budget}`, `in:#${big.name} ${word}`, `from:@me ${word}`];
    let checked = 0;
    let fileHits = 0;
    for (const session of [alice, bob]) {
      for (const q of queries) {
        const { hits, match } = pageThrough(session.userId, q);
        expect({ q, some: hits.length > 0 }).toEqual({ q, some: true });
        for (const hit of hits) {
          expect({ q, seq: hit.seq, snippet: hit.snippet }).toEqual({ q, seq: hit.seq, snippet: oracle(match, hit.seq)! });
          if (hit.snippet.includes(".pdf") || hit.snippet.includes(".csv")) fileHits += 1;
        }
        checked += hits.length;
      }
    }
    expect(checked).toBeGreaterThan(300);
    // A message with no text but a file still matches by its file's name, and shows it.
    expect(fileHits).toBeGreaterThan(0);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("stage 2 reads only the rows it is given; a row no longer indexed gets an empty snippet", () => {
    expect(pageSnippets(matchQuery(word), []).size).toBe(0);
    const missing = pageSnippets(matchQuery(word), [Number.MAX_SAFE_INTEGER]);
    expect(missing.get(Number.MAX_SAFE_INTEGER)).toBe("");
  });
});
