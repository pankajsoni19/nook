import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { bareUser, newChannel, person, post, type Json } from "./support/messagesKit";

const { searchRows } = await import("../server/messages/search");
const { parseSearch, resolveOperators } = await import("../server/messages/operators");

/**
 * Review F, M1 (D1603): `has:pin` visits only the pins of conversations the person can read. Without
 * `in:` the loop starts from the conversations, checked by the readable rule before any pin is joined
 * (by the pins' primary key); with `in:` it reads that conversation's pins by `message_pins_recent`.
 * A fixture where pins in a conversation the reader cannot read outnumber the readable ones 100:1.
 */

let reader: Session;
let owner: Session;
let open: Json;
let hidden: Json;
const readable: string[] = [];

beforeAll(async () => {
  owner = await person("Pbd Owner");
  reader = bareUser("Pbd Reader");
  open = await newChannel(owner);
  hidden = await newChannel(owner, { kind: "private" });
  for (const n of [0, 1]) readable.push((await post(owner, open.id, `open pin ${n}`)).message.id);
  const at = new Date().toISOString();
  const top = (db.query("UPDATE message_seq SET value = value + 200 RETURNING value").get() as { value: number }).value;
  db.transaction(() => {
    for (let n = 0; n < 200; n += 1) {
      const id = Bun.randomUUIDv7();
      db.query("INSERT INTO messages (id, seq, channel_id, thread_root_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, NULL, 'user', ?, 'hidden pin', 'hidden pin', ?)")
        .run(id, top - 200 + 1 + n, hidden.id, owner.userId, at);
      db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(hidden.id, id, owner.userId, at);
    }
    for (const id of readable) db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(open.id, id, owner.userId, at);
  })();
});

/** Runs `has:pin` searches and returns their pin statements' plans (the SQL the search really ran). */
function plansOf(run: () => void) {
  const seen: string[] = [];
  const original = db.query;
  (db as unknown as { query: typeof db.query }).query = ((sql: string) => {
    if (/message_pins p\b/.test(sql)) seen.push(sql);
    return original.call(db, sql);
  }) as typeof db.query;
  try { run(); } finally { delete (db as unknown as { query?: unknown }).query; }
  expect(seen.length).toBeGreaterThan(0);
  const params = { userId: reader.userId, channelId: open.id, fromUserId: null, before: null, limit: 21, match: '"pin"*' };
  return seen.map((sql) => (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(params as never) as Array<{ detail: string }>).map((row) => row.detail));
}

const search = (q: string) => {
  const parsed = parseSearch(q);
  return searchRows({ userId: reader.userId, q: parsed.words, limit: 20, operators: resolveOperators(reader.userId, parsed) });
};

describe("M1 has:pin visits readable conversations' pins only", () => {
  test("the hits are the readable pins; none of the 200 hidden ones", () => {
    for (const q of ["has:pin", "has:pin pin", `in:#${open.name} has:pin`, `in:#${open.name} has:pin pin`]) {
      const ids = search(q).rows.map((row) => row.id);
      expect({ q, ours: ids.filter((id) => readable.includes(id)).sort() }).toEqual({ q, ours: [...readable].sort() });
      expect(ids.some((id) => !readable.includes(id) && (db.query("SELECT channel_id FROM messages WHERE id = ?").get(id) as { channel_id: string }).channel_id === hidden.id)).toBe(false);
    }
  });

  test("without in: the plan starts from the conversations and reaches pins by conversation", () => {
    for (const plan of plansOf(() => { search("has:pin"); search("has:pin pin"); })) {
      // The readable rule (a correlated subquery) runs over the conversations before any pin is joined:
      // left in the join, SQLite checks it only after each pin (measured: 62 ms with 50,000 hidden pins, 0.4 ms now).
      expect(plan[0]).toBe("MATERIALIZE readable_channels");
      const tables = plan.filter((line) => /^(SCAN|SEARCH) \w+\b/.test(line));
      expect(tables[0]).toMatch(/^SCAN c\b/);
      const outer = plan.indexOf("SCAN rc");
      const pins = plan.findIndex((line) => /^SEARCH p USING (PRIMARY KEY|INDEX message_pins_recent|COVERING INDEX message_pins_recent) \(channel_id=\?/.test(line));
      expect(outer).toBeGreaterThan(0);
      expect(pins).toBe(outer + 1);
      expect(plan.some((line) => /^SCAN p\b/.test(line))).toBe(false);
    }
  });

  test("with in: the pins are that conversation's, by index", () => {
    for (const plan of plansOf(() => { search(`in:#${open.name} has:pin`); search(`in:#${open.name} has:pin pin`); })) {
      const tables = plan.filter((line) => /^(SCAN|SEARCH) \w+\b/.test(line));
      expect(tables[0]).toMatch(/^SEARCH p USING .*\(channel_id=\?/);
      expect(plan.some((line) => /^SCAN (p|c|m)\b/.test(line))).toBe(false);
    }
  });
});
