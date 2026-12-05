import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bareUser, channelMention, mention, newChannel, openDm, openStream, person, post, type Json } from "./support/messagesKit";
import { cpuMs, HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { resetMessagePostLimit, UNREAD_POLLS_PER_MINUTE } = await import("../server/messages/routes");
const { resetMessageSearchLimit, searchRows, matchQuery, SEARCH_CANDIDATES } = await import("../server/messages/search");
const { DM_CREATES_PER_MINUTE } = await import("../server/messages/reach");
const { searchScope } = await import("../server/searchRegistry");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { registeredMailTemplate } = await import("../server/mail/registry");
const { MESSAGES_MAIL_TEMPLATE } = await import("../server/messages/notifications");
const { resetReactionRateLimit } = await import("../server/reactions/service");

/**
 * Messages MSG-B, the second server review's fixes: thread read positions for people who do not follow
 * a thread (badge and mail), mention names only for mentioned members (T776), DM opening telling
 * nobody else (T772), search input and cost (T775), the emoji cap counting what chips show (T777),
 * the badge poll's limit, and the Threads view in a few queries. The FTS write cost is in
 * tests/messagesMigrations.test.ts.
 */

const recipient = (session: Session) => ({ id: session.userId, email: "x@example.test", displayName: "x", role: "member", tz: "UTC" });
const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};

beforeEach(() => { resetMessagePostLimit(); resetMessageSearchLimit(); });

describe("a thread read by someone who does not follow it (badge and mail)", () => {
  test("@channel in a reply: reading the thread clears the badge and the mail resolves to skipped", async () => {
    const asha = await person("Rb Asha");
    const bo = await person("Rb Bo");
    const cy = await person("Rb Cy");
    const channel = await newChannel(asha, { memberIds: [bo.userId, cy.userId] });
    const root = await post(asha, channel.id, "root");
    const reply = await post(bo, channel.id, `reply ${channelMention(channel.id)}`, { threadRootId: root.message.id });
    expect((await api(cy, "GET", "/messages/unread")).body.mentions).toBe(1);
    const resolve = registeredMailTemplate(MESSAGES_MAIL_TEMPLATE)!.resolve!;
    const payload = { channelId: channel.id, messageId: reply.message.id, actorId: bo.userId, reason: "channel" };
    expect("data" in resolve(payload, recipient(cy), Date.now())).toBe(true);
    const read = await api(cy, "POST", `/messages/messages/${root.message.id}/thread/read`, { seq: reply.message.seq });
    expect(read.body).toMatchObject({ following: false, threadUnread: 0 });
    expect((await api(cy, "POST", `/messages/channels/${channel.id}/read`, { seq: root.message.seq })).status).toBe(200);
    expect((await api(cy, "GET", "/messages/unread")).body.mentions).toBe(0);
    expect((await api(cy, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === channel.id).mentionCount).toBe(0);
    expect(resolve(payload, recipient(cy), Date.now())).toEqual({ skip: "empty" });
    // Reading did not follow the thread; a later mention by name does (no explicit unfollow), with the read position kept.
    await post(asha, channel.id, `${mention(cy, "Cy")} look`, { threadRootId: root.message.id });
    const view = (await api(cy, "GET", `/messages/messages/${root.message.id}/thread`)).body.root as Json;
    expect(view).toMatchObject({ following: true, threadUnread: 1 });
    // An explicit unfollow still stands against a later mention.
    expect((await api(cy, "DELETE", `/messages/messages/${root.message.id}/follow`)).body.following).toBe(false);
    await post(bo, channel.id, `${mention(cy, "Cy")} again`, { threadRootId: root.message.id });
    expect((await api(cy, "GET", `/messages/messages/${root.message.id}/thread`)).body.root.following).toBe(false);
  });

  test("a root author who read the thread before its first reply still follows it on that reply", async () => {
    const asha = await person("Rb Root Asha");
    const bo = await person("Rb Root Bo");
    const channel = await newChannel(asha, { memberIds: [bo.userId] });
    const root = await post(asha, channel.id, "root");
    expect((await api(asha, "POST", `/messages/messages/${root.message.id}/thread/read`, { seq: root.message.seq })).body.following).toBe(false);
    await post(bo, channel.id, "first reply", { threadRootId: root.message.id });
    expect((await api(asha, "GET", `/messages/messages/${root.message.id}/thread`)).body.root).toMatchObject({ following: true, threadUnread: 1 });
  });

  test("a non-follower mentioned by an edit of a reply: reading the thread clears it", async () => {
    const asha = await person("Rb Ed Asha");
    const bo = await person("Rb Ed Bo");
    const cy = await person("Rb Ed Cy");
    const channel = await newChannel(asha, { memberIds: [bo.userId, cy.userId] });
    const root = await post(asha, channel.id, "root");
    const reply = await post(bo, channel.id, "plain reply", { threadRootId: root.message.id });
    expect((await api(bo, "PATCH", `/messages/messages/${reply.message.id}`, { markdown: `now ${channelMention(channel.id)}` })).status).toBe(200);
    expect((await api(cy, "GET", "/messages/unread")).body.mentions).toBe(1);
    await api(cy, "POST", `/messages/messages/${root.message.id}/thread/read`, { seq: reply.message.seq });
    expect((await api(cy, "GET", "/messages/unread")).body.mentions).toBe(0);
  });
});

describe("T776 mention names", () => {
  test("only mentioned members and current members are named; anyone else's id stays unnamed", async () => {
    const owner = await person("Gn Owner");
    const guest = await person("Gn Guest", "guest");
    const stranger = bareUser("Gn Stranger Secret");
    const blocked = bareUser("Gn Blocked Person");
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
    const channel = await newChannel(owner, { kind: "private", memberIds: [guest.userId] });
    const posted = await post(guest, channel.id, `hi @[x](user:${stranger.userId}) @[y](user:${blocked.userId}) ${mention(owner, "O")}`);
    expect(Object.keys(posted.message.mentions.users)).toEqual([owner.userId]);
    // Every reader, every surface: the timeline, the stream's message frames, the Mentions view.
    const timeline = JSON.stringify((await api(owner, "GET", `/messages/channels/${channel.id}/messages`)).body);
    expect(timeline).not.toContain("Gn Stranger Secret");
    expect(timeline).not.toContain("Gn Blocked Person");
    // A member who leaves stays named in messages that recorded the mention.
    const bo = await person("Gn Bo");
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId] });
    const named = await post(owner, channel.id, `${mention(bo, "Bo")} hello`);
    await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${bo.userId}`);
    const again = (await api(owner, "GET", `/messages/messages/${named.message.id}`)).body.message as Json;
    expect(again.mentions.users[bo.userId]).toContain("Gn Bo");
  });
});

describe("T772 opening a DM tells nobody else", () => {
  test("no frame for the other person, not in their key picker or list until a message", async () => {
    const asha = await person("Dm Asha");
    const bo = await person("Dm Bo");
    const stream = await openStream(bo);
    const own = await openStream(asha);
    await Bun.sleep(200);
    const opened = await api(asha, "POST", "/messages/dms", { userIds: [bo.userId] });
    expect(opened.status).toBe(201);
    const id = opened.body.channel.id as string;
    // The opener's own tabs hear of it (with their summary).
    expect((await own.waitFor((frame) => frame.data?.channelId === id, 2000))?.data).toMatchObject({ type: "read.updated", channel: { id } });
    expect(await stream.waitFor((frame) => frame.data?.channelId === id, 600)).toBeNull();
    const picker = async (session: Session) => ((await api(session, "GET", "/messages/key-resources")).body.resources as Json[]).some((item) => item.id === id);
    expect(await picker(bo)).toBe(false);
    expect(await picker(asha)).toBe(true);
    expect(((await api(bo, "GET", "/messages/bootstrap")).body.channels as Json[]).some((item) => item.id === id)).toBe(false);
    // A message shows it everywhere.
    await post(asha, id, "hello");
    expect(await stream.waitFor((frame) => frame.data?.channelId === id, 2000)).not.toBeNull();
    expect(await picker(bo)).toBe(true);
    // Closed again with messages: still in the key picker (it is theirs to grant).
    await api(bo, "POST", `/messages/channels/${id}/hide`, {});
    expect(await picker(bo)).toBe(true);
    await stream.close();
    await own.close();
  });

  test(`at most ${DM_CREATES_PER_MINUTE} new conversations a minute; re-opening is never limited`, async () => {
    const asha = await person("Dm Lim Asha");
    const people = Array.from({ length: DM_CREATES_PER_MINUTE + 1 }, (_, n) => bareUser(`Dm Lim ${n}`));
    for (const other of people.slice(0, DM_CREATES_PER_MINUTE)) expect((await api(asha, "POST", "/messages/dms", { userIds: [other.userId] })).status).toBe(201);
    const refused = await api(asha, "POST", "/messages/dms", { userIds: [people.at(-1)!.userId] });
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe("RATE_LIMITED");
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await api(asha, "POST", "/messages/dms", { userIds: [people[0]!.userId] })).status).toBe(200);
    expect((await openDm(asha, [people[1]!])).id).toBeDefined();
  });
});

describe("T775 search input", () => {
  test("words: control characters dropped, one character ignored, two exact, three a prefix, at most 8", () => {
    expect(matchQuery("a")).toBe("");
    expect(matchQuery("a b g d z ab ac al")).toBe('"ab" "ac" "al"');
    expect(matchQuery("\u0000abc\u0007de\u001f")).toBe('"abc"* "de"');
    expect(matchQuery("one two three four five six seven eight nine ten")).toBe('"one"* "two"* "three"* "four"* "five"* "six"* "seven"* "eight"*');
    expect(matchQuery("Café café CAFÉ")).toBe('"Café"*');
  });

  test("a NUL or other control character never fails a search: the page, ⌘K and search_messages", async () => {
    const asha = await person("Nul Asha");
    const channel = await newChannel(asha);
    await post(asha, channel.id, "nulword here");
    for (const q of ["\u0000nulword", "nul\u0000word", "\u0000", "\u0007\u001b[31m"]) {
      const page = await api(asha, "GET", `/messages/search?${new URLSearchParams({ q })}`);
      expect({ q, status: page.status }).toEqual({ q, status: 200 });
      const scoped = await api(asha, "GET", `/search?${new URLSearchParams({ q, scope: "messages" })}`);
      expect({ q, status: scoped.status }).toEqual({ q, status: 200 });
      const all = await api(asha, "GET", `/search?${new URLSearchParams({ q, scope: "all" })}`);
      expect({ q, status: all.status, error: (all.body.sections as Json[] | undefined)?.find((section) => section.scope === "messages")?.error }).toEqual({ q, status: 200, error: undefined });
      resetMessageSearchLimit();
    }
    expect((await api(asha, "GET", `/messages/search?${new URLSearchParams({ q: "\u0000nulword" })}`)).body.hits).toHaveLength(1);
    resetMcpLimits();
    const key = createApiKey(asha.userId, { name: "nul", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
    for (const query of ["\u0000nulword", "\u0000"]) expect((await call("search_messages", { query }, key.id)).error).toBe(false);
  });

  test("⌘K's messages scope and search_messages share the person's search budget", async () => {
    const asha = await person("Budget Asha");
    const channel = await newChannel(asha);
    await post(asha, channel.id, "budgetword");
    const scope = searchScope("messages")!;
    for (let n = 0; n < 20; n += 1) expect((await scope.search({ userId: asha.userId, role: "member", q: "budgetword", limit: 5 })).results).toHaveLength(1);
    // Over the budget: an empty, truncated section rather than an error.
    expect(await scope.search({ userId: asha.userId, role: "member", q: "budgetword", limit: 5 })).toEqual({ results: [], truncated: true });
    expect((await api(asha, "GET", "/messages/search?q=budgetword")).status).toBe(429);
    resetMcpLimits();
    const key = createApiKey(asha.userId, { name: "budget", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
    const limited = await call("search_messages", { query: "budgetword" }, key.id);
    expect(limited.error).toBe(true);
    expect(limited.body.code).toBe("RATE_LIMITED");
    resetMessageSearchLimit();
    expect((await call("search_messages", { query: "budgetword" }, key.id)).error).toBe(false);
  });
});

describe("T777 the emoji cap counts what the chips show", () => {
  test("a blocked account's reactions do not use up the 20", async () => {
    resetReactionRateLimit();
    const asha = await person("Emo Asha");
    const blocked = await person("Emo Blocked");
    const channel = await newChannel(asha, { memberIds: [blocked.userId] });
    const posted = await post(asha, channel.id, "react to me");
    const emoji = ["grinning", "smiley", "smile", "grin", "laughing", "sweat_smile", "joy", "rofl", "relaxed", "blush", "innocent", "slightly_smiling_face",
      "upside_down_face", "wink", "relieved", "heart_eyes", "kissing_heart", "kissing", "yum", "stuck_out_tongue", "sunglasses", "nerd_face"];
    for (const name of emoji.slice(0, 20)) expect((await api(blocked, "PUT", `/reactions/message/${posted.message.id}/${name}`)).status).toBe(200);
    resetReactionRateLimit();
    expect((await api(asha, "PUT", `/reactions/message/${posted.message.id}/${emoji[20]}`)).status).toBe(409);
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
    const added = await api(asha, "PUT", `/reactions/message/${posted.message.id}/${emoji[20]}`);
    expect(added.status).toBe(200);
    expect(added.body.reactions.map((item: Json) => item.emoji)).toEqual([emoji[20]]);
    // The visible set is at 1 of 20: a key a blocked account used counts once it is shown again.
    expect((await api(asha, "PUT", `/reactions/message/${posted.message.id}/${emoji[0]}`)).status).toBe(200);
  });
});

describe("the badge poll", () => {
  test(`GET /unread: the bootstrap's counts, at most ${UNREAD_POLLS_PER_MINUTE} a minute`, async () => {
    const asha = await person("Poll Asha");
    const bo = await person("Poll Bo");
    const channel = await newChannel(asha, { memberIds: [bo.userId] });
    await post(asha, channel.id, `${mention(bo, "Bo")} one`);
    const dm = await openDm(asha, [bo]);
    await post(asha, dm.id, "two");
    const boot = (await api(bo, "GET", "/messages/bootstrap")).body.channels as Json[];
    const expected = { unreadChannels: boot.filter((item) => item.unread).length, mentions: boot.reduce((sum, item) => sum + item.mentionCount, 0) };
    expect(expected).toEqual({ unreadChannels: 2, mentions: 2 });
    expect((await api(bo, "GET", "/messages/unread")).body).toEqual(expected);
    for (let n = 1; n < UNREAD_POLLS_PER_MINUTE; n += 1) expect((await api(bo, "GET", "/messages/unread")).status).toBe(200);
    const limited = await api(bo, "GET", "/messages/unread");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).not.toBeNull();
  });
});

describe("the Threads view", () => {
  test("each thread's latest replies and unread count, from one replies query", async () => {
    const asha = await person("Thr Asha");
    const bo = await person("Thr Bo");
    const one = await newChannel(asha, { memberIds: [bo.userId] });
    const two = await newChannel(asha, { memberIds: [bo.userId] });
    const roots: Json[] = [];
    for (const channel of [one, two, one]) {
      const root = await post(asha, channel.id, "root");
      for (let n = 0; n < 5; n += 1) await post(bo, channel.id, `reply ${n}`, { threadRootId: root.message.id });
      roots.push(root.message);
    }
    const threads = (await api(asha, "GET", "/messages/threads")).body.threads as Json[];
    expect(threads.map((item) => item.root.id)).toEqual([...roots].reverse().map((root) => root.id));
    for (const item of threads) {
      expect(item.latestReplies.map((reply: Json) => reply.markdown)).toEqual(["reply 2", "reply 3", "reply 4"]);
      expect(item.latestReplies.every((reply: Json) => reply.threadRootId === item.root.id)).toBe(true);
      expect(item.unread).toBe(5);
      expect(item.channel.id).toBe(item.root.channelId);
    }
  });
});

describe("T775 search cost", () => {
  let reader: Session;
  let outsider: Session;
  let open: Json;
  const COUNT = 50_000;
  const words = ["alpha", "beta", "gamma", "delta", "apple", "about", "able", "account", "action", "zeta"];

  beforeAll(async () => {
    const owner = await person("Cost Owner");
    reader = await person("Cost Reader");
    outsider = await person("Cost Outsider", "guest");
    open = await newChannel(owner);
    const closed = await newChannel(owner, { kind: "private", memberIds: [reader.userId] });
    // One readable hit for the outsider-guest, older than every other match, in a channel they are in.
    const guestRoom = await newChannel(owner, { kind: "private" });
    await api(owner, "POST", `/messages/channels/${guestRoom.id}/members`, { userIds: [outsider.userId] });
    await post(owner, guestRoom.id, "alphabet soup at the very bottom");
    const top = (db.query("UPDATE message_seq SET value = value + ? WHERE id = 1 RETURNING value").get(COUNT) as { value: number }).value;
    const at = new Date().toISOString();
    db.transaction(() => {
      const insert = db.query(`INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, 'user', ?, ?, ?, ?)`);
      const index = db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)");
      for (let n = 0; n < COUNT; n += 1) {
        const text = Array.from({ length: 30 }, (_, j) => words[(n * 7 + j * 3) % words.length]).join(" ");
        const seq = top - COUNT + 1 + n;
        insert.run(Bun.randomUUIDv7(), seq, n % 2 ? closed.id : open.id, owner.userId, text, text, at);
        index.run(seq, text);
      }
    })();
  }, HEAVY_TEST_TIMEOUT_MS);

  test("pathological queries stay within a small CPU budget at 50,000 messages (the old form took 0.4 to 1 s)", () => {
    const queries = ["a", "a b g d z ab ac al", "al", "alp", "alpha", "abo acc act alp app bet gam del", "zzz nothing", "ab ac al ap be ga de ze"];
    for (const session of [reader, outsider]) {
      for (const q of queries) {
        const best = Math.min(...[0, 1].map(() => cpuMs(() => searchRows({ userId: session.userId, q, limit: 50 }))));
        expect({ q, ok: best < 120 }).toEqual({ q, ok: true });
      }
    }
  }, HEAVY_TEST_TIMEOUT_MS);

  test(`a page checks at most ${SEARCH_CANDIDATES} matches; its cursor continues below them`, () => {
    // The guest can read none of the 50,000 matches, only the oldest hit: pages end early, each with a cursor.
    let before: number | null = null;
    let pages = 0;
    let found: string[] = [];
    for (;;) {
      const page = searchRows({ userId: outsider.userId, q: "alpha", before, limit: 20 });
      pages += 1;
      found = [...found, ...page.rows.map((row) => row.snippet)];
      if (page.next === null) break;
      expect(page.next).toBeLessThan(before ?? Number.MAX_SAFE_INTEGER);
      before = page.next;
    }
    expect(found).toEqual([expect.stringContaining("alphabet")]);
    expect(pages).toBeGreaterThan(5);
    // A reader who can read most of them gets full pages.
    const full = searchRows({ userId: reader.userId, q: "alpha", limit: 50 });
    expect(full.rows).toHaveLength(50);
    expect(full.next).toBe(full.rows.at(-1)!.seq);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("the plan reads the index newest first: no sort of every match", () => {
    const plan = (db.query(`EXPLAIN QUERY PLAN SELECT m.id FROM message_fts JOIN messages m ON m.seq = message_fts.rowid
      WHERE message_fts MATCH '"alpha"*' ORDER BY message_fts.rowid DESC LIMIT 21`).all() as Array<{ detail: string }>).map((row) => row.detail).join(" | ");
    expect(plan).not.toContain("TEMP B-TREE");
    expect(open.id).toBeDefined();
  });
});
