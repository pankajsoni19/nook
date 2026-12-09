import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, type Json } from "./support/messagesKit";
import { HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { searchRows, indexMessage } = await import("../server/messages/search");
const { parseSearch, resolveOperators } = await import("../server/messages/operators");

/**
 * MSG-F (docs/plan/MESSAGES.md §11.3): `has:pin` starts from the pins table, so a page is never an
 * empty window. The MSG-C path (a window of messages, the pin as a filter) is reproduced here by the
 * same search with `windowedPins` (tests only); paged to the end, both give
 * the same hits in the same order with the same snippets, for words and operators combined.
 */

let alice: Session;
let bob: Session;
let big: Json;
let other: Json;
let secret: Json;
const word = `pz${Math.random().toString(36).slice(2, 7)}`;

type Page = { rows: Array<{ id: string; seq: number; snippet: string }>; next: number | null };
function pageThrough(run: (before: number | null) => Page) {
  const hits: Array<{ id: string; snippet: string }> = [];
  let before: number | null = null;
  let pages = 0;
  let empty = 0;
  for (;;) {
    const page = run(before);
    pages += 1;
    if (!page.rows.length && page.next !== null) empty += 1;
    hits.push(...page.rows.map((row) => ({ id: row.id, snippet: row.snippet })));
    if (page.next === null) break;
    before = page.next;
    if (pages > 10_000) throw new Error("no end");
  }
  return { hits, pages, empty };
}

beforeAll(async () => {
  alice = await person("Pin Alice");
  bob = await person("Pin Bob");
  big = await newChannel(alice);
  other = await newChannel(alice);
  secret = await newChannel(alice, { kind: "private" });
  await api(alice, "POST", `/messages/channels/${big.id}/members`, { userIds: [bob.userId] });
  await api(alice, "POST", `/messages/channels/${other.id}/members`, { userIds: [bob.userId] });
  // 30,000 messages over three conversations; every 300th pinned (100 pins a conversation at most).
  const COUNT = 30_000;
  const top = (db.query("UPDATE message_seq SET value = value + ? WHERE id = 1 RETURNING value").get(COUNT) as { value: number }).value;
  const at = new Date().toISOString();
  const rooms = [big.id, other.id, secret.id];
  db.transaction(() => {
    const insert = db.query("INSERT INTO messages (id, seq, channel_id, thread_root_id, author_kind, author_user_id, body_md, text_fallback, created_at, has_link, reply_count) VALUES (?, ?, ?, NULL, 'user', ?, ?, ?, ?, ?, ?)");
    const pin = db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)");
    for (let n = 0; n < COUNT; n += 1) {
      const id = Bun.randomUUIDv7();
      const seq = top - COUNT + 1 + n;
      const room = rooms[n % 3]!;
      const text = n % 7 === 0 ? `note ${word} number ${n}` : `plain words ${n}`;
      insert.run(id, seq, room, n % 2 ? alice.userId : bob.userId, text, text, at, n % 5 === 0 ? 1 : 0, n % 11 === 0 ? 2 : 0);
      indexMessage(seq, text, true);
      if (n % 100 === 0) pin.run(room, id, alice.userId, at);
    }
  })();
}, HEAVY_TEST_TIMEOUT_MS);

describe("has:pin starts from the pins", () => {
  const queries = () => ["has:pin", `has:pin ${word}`, `in:#${big.name} has:pin`, `in:#${big.name} has:pin ${word}`, "has:pin has:link", "has:pin is:thread", `has:pin from:@me`, `has:pin ${word} has:link`, "has:pin before:2000-01-01"];

  test("the same hits, order and snippets as the windowed path, for words and other operators; no empty pages", () => {
    for (const session of [alice, bob]) {
      for (const q of queries()) {
        const parsed = parseSearch(q);
        const operators = resolveOperators(session.userId, parsed);
        const fresh = pageThrough((before) => searchRows({ userId: session.userId, q: parsed.words, limit: 20, before, operators }));
        const windowed = pageThrough((before) => searchRows({ userId: session.userId, q: parsed.words, limit: 20, before, operators, windowedPins: true }));
        expect({ q, who: session === alice ? "alice" : "bob", hits: fresh.hits }).toEqual({ q, who: session === alice ? "alice" : "bob", hits: windowed.hits });
        expect({ q, empty: fresh.empty }).toEqual({ q, empty: 0 });
        expect(fresh.pages).toBeLessThanOrEqual(Math.ceil(fresh.hits.length / 20) + 1);
      }
    }
    // Bob cannot read the private conversation: none of its pins.
    const secretIds = new Set((db.query("SELECT message_id FROM message_pins WHERE channel_id = ?").all(secret.id) as Array<{ message_id: string }>).map((row) => row.message_id));
    const bobs = pageThrough((before) => searchRows({ userId: bob.userId, q: "", limit: 50, before, operators: resolveOperators(bob.userId, parseSearch("has:pin")) }));
    // Other files' public channels may hold pins too (one database per run): count this file's.
    const ours = new Set((db.query("SELECT message_id FROM message_pins WHERE channel_id IN (?, ?)").all(big.id, other.id) as Array<{ message_id: string }>).map((row) => row.message_id));
    expect(bobs.hits.filter((hit) => ours.has(hit.id)).length).toBe(200);
    expect(bobs.hits.some((hit) => secretIds.has(hit.id))).toBe(false);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("timings: paging all of has:pin from the pins vs the windowed path", () => {
    const operators = resolveOperators(alice.userId, parseSearch("has:pin"));
    const time = (run: () => unknown) => { const start = performance.now(); run(); return performance.now() - start; };
    const fresh = Math.min(...[0, 1, 2].map(() => time(() => pageThrough((before) => searchRows({ userId: alice.userId, q: "", limit: 20, before, operators })))));
    const windowed = Math.min(...[0, 1, 2].map(() => time(() => pageThrough((before) => searchRows({ userId: alice.userId, q: "", limit: 20, before, operators, windowedPins: true })))));
    const first = Math.min(...[0, 1, 2].map(() => time(() => searchRows({ userId: alice.userId, q: "", limit: 20, operators }))));
    console.log(`has:pin over 30,000 messages, 300 pins: all pages ${fresh.toFixed(1)} ms from the pins, ${windowed.toFixed(1)} ms windowed; first page ${first.toFixed(1)} ms`);
    expect(fresh).toBeLessThan(windowed);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("the plan starts from message_pins and checks words by rowid", () => {
    const plan = (db.query(`EXPLAIN QUERY PLAN SELECT m.id FROM message_pins p CROSS JOIN messages m ON m.id = p.message_id CROSS JOIN channels c ON c.id = m.channel_id
      CROSS JOIN message_fts ON message_fts.rowid = m.seq AND message_fts MATCH '"abc"*' ORDER BY m.seq DESC LIMIT 21`).all() as Array<{ detail: string }>).map((row) => row.detail).join(" | ");
    expect(plan.split(" | ")[0]).toMatch(/^SCAN p\b/);
    expect(plan).toContain("VIRTUAL TABLE INDEX");
  });
});
