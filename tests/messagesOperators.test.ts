import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bareUser, newChannel, openDm, person, post, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";
import { cpuMs, HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetMessageSearchLimit, searchRows, searchableText } = await import("../server/messages/search");
const { parseSearch, resolveOperators } = await import("../server/messages/operators");
const { searchScope } = await import("../server/searchRegistry");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");

/**
 * Messages MSG-C search operators (docs/plan/MESSAGES.md §8.6, D1560, T785), on the search page, ⌘K's
 * `messages` scope and `search_messages`; plus the MSG-B leftovers on search text (D1562).
 */

let alice: Session;
let bob: Session;
let carol: Session;
let general: Json;
let secret: Json;
let dm: Json;
let bobName: string;
const tag = `opr${Math.random().toString(36).slice(2, 6)}`;

const search = async (session: Session, q: string, extra: Record<string, string> = {}) => api(session, "GET", `/messages/search?${new URLSearchParams({ q, ...extra })}`);
const ids = (body: Json) => (body.hits as Json[]).map((hit) => hit.message.id);

beforeAll(async () => {
  alice = await person("Opr Alice");
  bob = await person("Opr Bob Two");
  carol = await person("Opr Carol");
  general = await newChannel(alice);
  await api(alice, "POST", `/messages/channels/${general.id}/members`, { userIds: [bob.userId, carol.userId] });
  secret = await newChannel(alice, { kind: "private" });
  await api(alice, "POST", `/messages/channels/${secret.id}/members`, { userIds: [bob.userId] });
  dm = await openDm(alice, [bob]);
  bobName = (db.query("SELECT display_name FROM users WHERE id = ?").get(bob.userId) as { display_name: string }).display_name;
});
beforeEach(() => { resetMessagePostLimit(); resetMessageSearchLimit(); resetMcpLimits(); });

describe("parsing", () => {
  test("operators, quoted values, unknown operators and wrong values stay words", () => {
    expect(parseSearch(`deploy in:#general from:"Priya Patel" has:pin has:link on:2026-12-01 is:thread`)).toMatchObject({
      words: "deploy", in: ["#general"], from: ["Priya Patel"], has: ["pin", "link"], on: "2026-12-01", isThread: true, any: true
    });
    expect(parseSearch("note:x has:cake is:open before:soon http://example.test")).toMatchObject({ words: "note:x has:cake is:open before:soon http://example.test", any: false });
    expect(parseSearch("in:@Bob after:yesterday")).toMatchObject({ words: "", in: ["@Bob"], after: "yesterday", any: true });
  });

  test("dates resolve in the caller's mail time zone, else UTC; an impossible date or range matches nothing", () => {
    const now = Date.parse("2026-12-06T02:00:00.000Z");
    expect(resolveOperators(alice.userId, parseSearch("on:2026-12-05"), now)).toMatchObject({ since: "2026-12-05T00:00:00.000Z", until: "2026-12-06T00:00:00.000Z" });
    db.query(`INSERT INTO email_prefs (user_id, tz, updated_at) VALUES (?, 'America/New_York', ?) ON CONFLICT (user_id) DO UPDATE SET tz = excluded.tz`).run(carol.userId, new Date().toISOString());
    // 02:00 UTC on the 6th is still the 5th in New York.
    expect(resolveOperators(carol.userId, parseSearch("on:today"), now)).toMatchObject({ since: "2026-12-05T05:00:00.000Z", until: "2026-12-06T05:00:00.000Z" });
    expect(resolveOperators(carol.userId, parseSearch("before:yesterday"), now)).toMatchObject({ since: null, until: "2026-12-04T05:00:00.000Z" });
    expect(resolveOperators(alice.userId, parseSearch("on:2026-02-30"), now).nothing).toBe(true);
    expect(resolveOperators(alice.userId, parseSearch("after:2026-12-05 before:2026-12-05"), now).nothing).toBe(true);
  });
});

describe("T785 each operator", () => {
  test("in:, from:, has:, is:thread, dates; operators alone; the old parameters still work", async () => {
    const plain = await post(alice, general.id, `${tag} plain words`);
    const linked = await post(bob, general.id, `${tag} see https://example.test/doc`);
    const pinned = await post(carol, general.id, `${tag} pin me`);
    await api(carol, "PUT", `/messages/messages/${pinned.message.id}/pin`);
    const reacted = await post(alice, general.id, `${tag} react to me`);
    await api(bob, "PUT", `/reactions/message/${reacted.message.id}/thumbs_up`);
    const file = await upload(alice, "opr.txt", "x", { attachTo: "message" });
    const withFile = (await api(alice, "POST", `/messages/channels/${general.id}/messages`, { markdown: `${tag} with a file`, fileIds: [file.id] })).body.message as Json;
    const reply = await post(bob, general.id, `${tag} a reply`, { threadRootId: plain.message.id });
    const inSecret = await post(bob, secret.id, `${tag} in the secret`);
    const inDm = await post(alice, dm.id, `${tag} in the dm`);

    expect(ids((await search(alice, `${tag} in:#${general.name}`)).body)).not.toContain(inSecret.message.id);
    expect(ids((await search(alice, `${tag} in:${secret.name}`)).body)).toEqual([inSecret.message.id]);
    expect(ids((await search(alice, `${tag} in:@"${bobName}"`)).body)).toEqual([inDm.message.id]);
    expect(ids((await search(alice, `${tag} from:me in:#${general.name}`)).body).sort()).toEqual([plain.message.id, reacted.message.id, withFile.id].sort());
    expect(ids((await search(alice, `${tag} from:"${bobName}" in:#${general.name}`)).body).sort()).toEqual([linked.message.id, reply.message.id].sort());
    expect(ids((await search(alice, `${tag} has:link`)).body)).toEqual([linked.message.id]);
    expect(ids((await search(alice, `${tag} has:pin`)).body)).toEqual([pinned.message.id]);
    expect(ids((await search(alice, `${tag} has:reaction`)).body)).toEqual([reacted.message.id]);
    expect(ids((await search(alice, `${tag} has:file`)).body)).toEqual([withFile.id]);
    expect(ids((await search(alice, `${tag} is:thread in:#${general.name}`)).body).sort()).toEqual([plain.message.id, reply.message.id].sort());
    expect(ids((await search(alice, `${tag} on:today`)).body).length).toBeGreaterThanOrEqual(8);
    expect(ids((await search(alice, `${tag} before:2000-01-01`)).body)).toEqual([]);
    expect(ids((await search(alice, `${tag} after:yesterday`)).body).length).toBeGreaterThanOrEqual(8);
    // Operators alone (no words).
    expect(ids((await search(alice, `has:pin in:#${general.name}`)).body)).toEqual([pinned.message.id]);
    expect(ids((await search(alice, `has:file from:me`)).body)).toContain(withFile.id);
    // channel= and from= keep working beside operators.
    expect(ids((await search(alice, `${tag} has:link`, { channel: general.id, from: bob.userId })).body)).toEqual([linked.message.id]);
    expect(ids((await search(alice, `${tag} in:#${general.name}`, { channel: secret.id })).body)).toEqual([]);
  });

  test("an operator naming what the caller cannot read or see matches nothing, with the same empty page as no hits", async () => {
    await post(bob, secret.id, `${tag} hidden from carol`);
    const blocked = bareUser("Opr Blocked");
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
    const empty = (await search(carol, `zzzz${tag}nothing`)).body;
    expect(empty).toEqual({ hits: [], nextCursor: null });
    for (const q of [`${tag} in:#${secret.name}`, `${tag} in:#no-such-channel-${tag}`, `in:#${secret.name}`, `${tag} in:@"${bobName}"`, `${tag} from:"Opr Blocked ${blocked.userId.slice(0, 4)}"`, `from:@nobody-${tag}`, `${tag} in:"Bad Name!"`]) {
      const result = await search(carol, q);
      expect({ q, status: result.status, body: result.body }).toEqual({ q, status: 200, body: empty });
    }
  });

  test("⌘K's messages scope and search_messages take operators; keys stay inside their reach", async () => {
    const hit = await post(bob, general.id, `${tag} palette words https://example.test`);
    const scope = searchScope("messages")!;
    const results = await scope.search({ userId: alice.userId, role: "member", q: `${tag} has:link from:"${bobName}"`, limit: 10 });
    expect(results.results.map((result) => result.id)).toContain(hit.message.id);
    const key = createApiKey(alice.userId, { name: "opr", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: "channel", resourceId: general.id }] });
    const found = await invokeMcpToolForTests("search_messages", { query: `has:link in:#${general.name}` }, key.id) as Json;
    expect(JSON.parse(found.content[0].text).hits.map((item: Json) => item.messageId)).toContain(hit.message.id);
    // The key's grant names only #general: in:secret finds nothing through it.
    const outside = await invokeMcpToolForTests("search_messages", { query: `${tag} in:#${secret.name}` }, key.id) as Json;
    expect(JSON.parse(outside.content[0].text).hits).toEqual([]);
  });

  test("suggestions: readable conversations (private flagged) and people the caller may see", async () => {
    const asBob = (await api(bob, "GET", `/messages/search/suggest?q=${encodeURIComponent(`in:${secret.name.slice(0, -2)}`)}`)).body.suggestions as Json[];
    expect(asBob.find((item) => item.id === secret.id)).toEqual({ kind: "channel", operator: `in:#${secret.name}`, label: `#${secret.name}`, id: secret.id, private: true });
    const asCarol = (await api(carol, "GET", `/messages/search/suggest?q=${encodeURIComponent(`in:${secret.name}`)}`)).body.suggestions as Json[];
    expect(asCarol.map((item) => item.id)).not.toContain(secret.id);
    const people = (await api(carol, "GET", `/messages/search/suggest?q=from:${encodeURIComponent(bobName.slice(0, 8))}`)).body.suggestions as Json[];
    expect(people.find((item) => item.id === bob.userId)).toEqual({ kind: "person", operator: `from:"@${bobName}"`, label: bobName, id: bob.userId });
  });
});

describe("MSG-B leftovers on search", () => {
  test("card text is indexed and shown without Markdown markers; private channels are flagged in ⌘K's channels scope", async () => {
    expect(searchableText("**Deploy** _done_ by @Asha\n- item one\n> quoted `code`")).toBe("Deploy done by @Asha\nitem one\nquoted code");
    expect(searchableText("snake_case_name stays")).toBe("snake_case_name stays");
    const key = createApiKey(alice.userId, { name: "card", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    await invokeMcpToolForTests("post_message", { channelId: general.id, text: `${tag}card`, blocks: [{ type: "section", text: `**${tag}bold** and _${tag}italic_` }] }, key.id);
    const hits = (await search(bob, `${tag}bold`)).body.hits as Json[];
    expect(hits).toHaveLength(1);
    expect(hits[0]!.snippet).not.toContain("**");
    expect(hits[0]!.snippet).not.toContain("_");
    const channels = await searchScope("channels")!.search({ userId: alice.userId, role: "member", q: secret.name, limit: 5 });
    expect(channels.results.find((result) => result.id === secret.id)).toMatchObject({ private: true });
    expect(channels.results.find((result) => result.id === general.id)?.private).toBeUndefined();
  });
});

describe("T785 cost: operator-only queries stay bounded at 50,000 messages", () => {
  let big: Json;
  beforeAll(async () => {
    big = await newChannel(alice);
    const COUNT = 50_000;
    const top = (db.query("UPDATE message_seq SET value = value + ? WHERE id = 1 RETURNING value").get(COUNT) as { value: number }).value;
    const at = new Date().toISOString();
    db.transaction(() => {
      const insert = db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at, has_link) VALUES (?, ?, ?, 'user', ?, 'x', 'x', ?, ?)");
      for (let n = 0; n < COUNT; n += 1) insert.run(Bun.randomUUIDv7(), top - COUNT + 1 + n, n % 3 ? big.id : general.id, n % 2 ? alice.userId : bob.userId, at, n % 97 === 0 ? 1 : 0);
    })();
  }, HEAVY_TEST_TIMEOUT_MS);

  test("each query checks at most one window of candidates", () => {
    const queries = ["has:pin", "has:reaction", "has:file", `in:#${big.name} has:pin`, `in:#${big.name} has:link`, "from:me has:pin", "is:thread", "before:2000-01-01", `from:"${bobName}" has:file`];
    for (const session of [alice, carol]) {
      for (const q of queries) {
        const parsed = parseSearch(q);
        const operators = resolveOperators(session.userId, parsed);
        const best = Math.min(...[0, 1].map(() => cpuMs(() => searchRows({ userId: session.userId, q: parsed.words, limit: 50, operators }))));
        expect({ q, ok: best < 120 }).toEqual({ q, ok: true });
      }
    }
    // A page that finds nothing still ends with a cursor below its window (clients keep paging).
    const page = searchRows({ userId: alice.userId, q: "", limit: 20, operators: resolveOperators(alice.userId, parseSearch(`in:#${big.name} has:file`)) });
    expect(page.rows).toEqual([]);
    expect(page.next).not.toBeNull();
    // MSG-F: `has:pin` starts from the pins, so a conversation without pins is one empty last page.
    const pins = searchRows({ userId: alice.userId, q: "", limit: 20, operators: resolveOperators(alice.userId, parseSearch(`in:#${big.name} has:pin`)) });
    expect(pins).toEqual({ rows: [], hasMore: false, next: null });
  }, HEAVY_TEST_TIMEOUT_MS);

  test("the query plans use the keyset indexes", () => {
    const plan = (sql: string) => (db.query(`EXPLAIN QUERY PLAN ${sql}`).all(big.id) as Array<{ detail: string }>).map((row) => row.detail).join(" | ");
    expect(plan("SELECT w.seq FROM messages w WHERE w.channel_id = ? AND w.seq < 1e15 ORDER BY w.seq DESC LIMIT 1 OFFSET 1999")).toContain("messages_channel_seq");
    expect(plan("SELECT w.seq FROM messages w WHERE w.author_user_id = ? ORDER BY w.seq DESC LIMIT 1 OFFSET 1999")).toContain("messages_author_seq");
  });
});
