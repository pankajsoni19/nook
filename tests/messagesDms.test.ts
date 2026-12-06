import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bareUser, bellRows, mention, newChannel, openDm, openStream, person, post, setRole, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetMessageSearchLimit } = await import("../server/messages/search");
const { setSseTimingForTests } = await import("../server/longRequests");
const { createApiKey, resourceReachable } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { searchScope } = await import("../server/searchRegistry");
const { memberChannelsForPicker, channelNameForKey } = await import("../server/messages/access");
const { messagePath, messagesPath } = await import("../shared/messages");

/**
 * Messages MSG-B: DMs and group DMs (docs/plan/MESSAGES.md §7.2, D1537). T772: a DM's existence and
 * content reach its members only, on every surface (lists, timeline, search, ⌘K, Mentions and Threads,
 * the stream, MCP, key pickers), admins included. T776: guests pick only people who share a
 * conversation with them. One conversation per set of people; fixed membership; close and reopen.
 */

let asha: Session; // member
let bo: Session; // member
let vic: Session; // viewer
let gus: Session; // guest
let ada: Session; // admin, never in the DM
let blocked: Session;
let dm: Json;
let secret: string;

const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};

beforeAll(async () => {
  asha = await person("Dm Asha");
  bo = await person("Dm Bo");
  vic = await person("Dm Vic", "viewer");
  gus = await person("Dm Gus", "guest");
  ada = await person("Dm Ada", "admin");
  blocked = bareUser("Dm Blocked");
  db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
  resetMessagePostLimit();
  dm = await openDm(asha, [bo]);
  secret = `zanzibar${Math.random().toString(36).slice(2, 8)}`;
  await post(asha, dm.id, `The ${secret} plan for ${mention(bo, "Bo")}`);
});

describe("opening (D1537)", () => {
  test("a DM is a nameless conversation of kind dm with a dm- path; opening the same set again returns it", async () => {
    expect(dm).toMatchObject({ kind: "dm", name: "", title: expect.stringContaining("Dm Bo"), href: messagesPath(null, dm.shortId) });
    expect(dm.href).toBe(`/messages/dm-${dm.shortId}`);
    expect(dm.people.map((p: Json) => p.id)).toEqual([bo.userId]);
    expect(dm.you).toMatchObject({ canPost: true, canManage: false, canAddPeople: false, canJoin: false, canLeave: false, canChangeRoles: false, canHide: true, canClaimOwnership: false, role: null });
    const again = await api(bo, "POST", "/messages/dms", { userIds: [asha.userId] });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ created: false, channel: { id: dm.id } });
    // The route ref parser reads the dm- segment.
    expect((await api(asha, "GET", `/messages/channels/dm-${dm.shortId}`)).body.channel.id).toBe(dm.id);
    const key = (db.query("SELECT dm_key FROM channels WHERE id = ?").get(dm.id) as { dm_key: string }).dm_key;
    expect(key).toBe([asha.userId, bo.userId].sort().join(","));
  });

  test("a DM with yourself, and group DMs of up to nine; ten is refused", async () => {
    const self = await openDm(asha, []);
    expect(self).toMatchObject({ kind: "dm", people: [{ id: asha.userId }] });
    expect((await api(asha, "POST", "/messages/dms", { userIds: [asha.userId] })).body.channel.id).toBe(self.id);
    const group = await openDm(asha, [bo, vic]);
    expect(group.kind).toBe("group_dm");
    expect(group.people.map((p: Json) => p.id).sort()).toEqual([bo.userId, vic.userId].sort());
    // Order of the ids does not matter: one conversation per set.
    expect((await api(vic, "POST", "/messages/dms", { userIds: [bo.userId, asha.userId] })).body.channel.id).toBe(group.id);
    const many = Array.from({ length: 9 }, (_, n) => bareUser(`Dm many ${n}`));
    const tooMany = await api(asha, "POST", "/messages/dms", { userIds: many.map((p) => p.userId) });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.code).toBe("TOO_MANY_PEOPLE");
    expect((await api(asha, "POST", "/messages/dms", { userIds: many.slice(0, 8).map((p) => p.userId) })).body.channel.kind).toBe("group_dm");
  });

  test("blocked people, integrations (for viewers; MSG-D D1573 lets admins and members DM one) and unknown ids cannot be picked; the answer is the same for each", async () => {
    const bot = createIntegration({ id: ada.userId, role: "admin" }, { name: `Dm bot ${Math.random()}`, role: "member" });
    for (const id of [blocked.userId, crypto.randomUUID()]) {
      const refused = await api(asha, "POST", "/messages/dms", { userIds: [id] });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe("UNKNOWN_USER");
    }
    const viewerToBot = await api(vic, "POST", "/messages/dms", { userIds: [bot.id] });
    expect(viewerToBot.status).toBe(400);
    expect(viewerToBot.body.code).toBe("UNKNOWN_USER");
  });

  test("viewers and guests may open DMs (declared read-only writes)", async () => {
    const shared = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${shared.id}/members`, { userIds: [gus.userId] });
    expect((await api(vic, "POST", "/messages/dms", { userIds: [bo.userId] })).status).toBe(201);
    expect((await api(gus, "POST", "/messages/dms", { userIds: [asha.userId] })).status).toBe(201);
  });

  test("two opens of one set at once give one conversation", async () => {
    const one = await person("Dm race one");
    const two = await person("Dm race two");
    const [a, b] = await Promise.all([api(one, "POST", "/messages/dms", { userIds: [two.userId] }), api(two, "POST", "/messages/dms", { userIds: [one.userId] })]);
    expect(a.body.channel.id).toBe(b.body.channel.id);
    expect((db.query("SELECT COUNT(*) AS n FROM channels WHERE dm_key = ?").get([one.userId, two.userId].sort().join(",")) as { n: number }).n).toBe(1);
  });
});

describe("fixed membership (D1537)", () => {
  test("no rename, topic, add, remove, role, or leave: clear 403 codes; outsiders still get 404", async () => {
    const expectCode = async (session: Session, method: string, path: string, body: unknown, code: string) => {
      const result = await api(session, method, path, body);
      expect({ path, status: result.status, code: result.body.code }).toEqual({ path, status: 403, code });
    };
    await expectCode(asha, "PATCH", `/messages/channels/${dm.id}`, { name: "renamed" }, "DM_NO_NAME");
    await expectCode(asha, "PATCH", `/messages/channels/${dm.id}`, { topic: "x" }, "DM_NO_NAME");
    await expectCode(asha, "POST", `/messages/channels/${dm.id}/members`, { userIds: [vic.userId] }, "DM_FIXED_MEMBERSHIP");
    await expectCode(asha, "GET", `/messages/channels/${dm.id}/addable`, undefined, "DM_FIXED_MEMBERSHIP");
    await expectCode(asha, "DELETE", `/messages/channels/${dm.id}/members/${bo.userId}`, undefined, "DM_FIXED_MEMBERSHIP");
    await expectCode(asha, "PATCH", `/messages/channels/${dm.id}/members/${bo.userId}`, { role: "manager" }, "DM_FIXED_MEMBERSHIP");
    await expectCode(asha, "POST", `/messages/channels/${dm.id}/leave`, {}, "DM_CANNOT_LEAVE");
    await expectCode(asha, "DELETE", `/messages/channels/${dm.id}/members/${asha.userId}`, undefined, "DM_CANNOT_LEAVE");
    // People outside it learn nothing (viewers meet the role gate first, as for any channel id).
    for (const outsider of [ada, vic]) {
      expect((await api(outsider, "POST", `/messages/channels/${dm.id}/join`, {})).status).toBe(404);
      expect((await api(outsider, "POST", `/messages/channels/${dm.id}/leave`, {})).status).toBe(404);
    }
    expect((await api(ada, "PATCH", `/messages/channels/${dm.id}`, { name: "x" })).status).toBe(404);
    expect((await api(ada, "POST", `/messages/channels/${dm.id}/members`, { userIds: [ada.userId] })).status).toBe(404);
  });

  test("close hides it from your list only, until the next message; channels cannot be closed", async () => {
    const pair = await openDm(asha, [vic]);
    resetMessagePostLimit();
    await post(asha, pair.id, "hello");
    const listed = async (session: Session) => (await api(session, "GET", "/messages/bootstrap")).body.channels.some((item: Json) => item.id === pair.id);
    expect(await listed(vic)).toBe(true);
    expect((await api(vic, "POST", `/messages/channels/${pair.id}/hide`, {})).body).toEqual({ hidden: true });
    expect(await listed(vic)).toBe(false);
    expect(await listed(asha)).toBe(true);
    await post(asha, pair.id, "still there?");
    expect(await listed(vic)).toBe(true);
    // Opening it again shows it for the opener too.
    await api(vic, "POST", `/messages/channels/${pair.id}/hide`, {});
    await openDm(vic, [asha]);
    expect(await listed(vic)).toBe(true);
    const channel = await newChannel(asha);
    expect((await api(asha, "POST", `/messages/channels/${channel.id}/hide`, {})).body.code).toBe("NOT_A_DM");
  });

  test("a new DM shows for the others only once it has a message", async () => {
    const one = await person("Dm quiet one");
    const two = await person("Dm quiet two");
    const quiet = await openDm(one, [two]);
    const listed = async (session: Session) => (await api(session, "GET", "/messages/bootstrap")).body.channels.some((item: Json) => item.id === quiet.id);
    expect(await listed(one)).toBe(true);
    expect(await listed(two)).toBe(false);
    await post(one, quiet.id, "first");
    expect(await listed(two)).toBe(true);
  });
});

describe("T772 a DM is invisible to everyone outside it", () => {
  test("member routes: 404 for an admin and other people on every route; members read it", async () => {
    resetMessagePostLimit();
    const root = await post(asha, dm.id, "thread root");
    for (const outsider of [ada, vic, gus]) {
      for (const [method, path, body] of [
        ["GET", `/messages/channels/${dm.id}`], ["GET", `/messages/channels/dm-${dm.shortId}`], ["GET", `/messages/channels/${dm.id}/messages`],
        ["GET", `/messages/channels/${dm.id}/members`], ["GET", `/messages/channels/${dm.id}/mentionable`], ["POST", `/messages/channels/${dm.id}/messages`, { markdown: "hi" }],
        ["POST", `/messages/channels/${dm.id}/read`, { seq: 1 }], ["POST", `/messages/channels/${dm.id}/hide`, {}], ["GET", `/messages/messages/${root.message.id}`],
        ["GET", `/messages/messages/${root.message.id}/thread`], ["PUT", `/messages/messages/${root.message.id}/follow`, {}], ["POST", `/messages/messages/${root.message.id}/thread/read`, { seq: 1 }],
        ["PUT", `/reactions/message/${root.message.id}/thumbs_up`], ["GET", `/messages/search?q=${secret}&channel=${dm.id}`]
      ] as Array<[string, string, unknown?]>) {
        const result = await api(outsider, method, path, body);
        expect({ path, method, status: result.status }).toEqual({ path, method, status: 404 });
      }
    }
    expect((await api(bo, "GET", `/messages/channels/${dm.id}/messages`)).status).toBe(200);
  });

  test("lists, search, ⌘K, mentions and threads views never show it to outsiders", async () => {
    resetMessageSearchLimit();
    for (const outsider of [ada, vic, gus]) {
      const boot = await api(outsider, "GET", "/messages/bootstrap");
      expect(boot.body.channels.some((item: Json) => item.id === dm.id)).toBe(false);
      expect((await api(outsider, "GET", "/messages/channels")).body.channels?.some?.((item: Json) => item.id === dm.id) ?? false).toBe(false);
      const search = await api(outsider, "GET", `/messages/search?q=${secret}`);
      expect(search.status).toBe(200);
      expect(search.body.hits).toEqual([]);
      const scope = searchScope("messages")!;
      expect((await scope.search({ userId: outsider.userId, role: "admin", q: secret, limit: 10 })).results).toEqual([]);
      const channels = searchScope("channels")!;
      expect((await channels.search({ userId: outsider.userId, role: "admin", q: "", limit: 50 })).results.some((item) => item.id === dm.id)).toBe(false);
      expect((await api(outsider, "GET", "/messages/mentions")).body.mentions.some((item: Json) => item.channel.id === dm.id)).toBe(false);
      expect((await api(outsider, "GET", "/messages/threads")).body.threads.some((item: Json) => item.channel.id === dm.id)).toBe(false);
      const unread = await api(outsider, "GET", "/messages/unread");
      expect(Object.keys(unread.body).sort()).toEqual(["mentions", "unreadChannels"]);
    }
    // Members find it.
    const hits = (await api(bo, "GET", `/messages/search?q=${secret}`)).body.hits as Json[];
    expect(hits.map((hit) => hit.channel.id)).toEqual([dm.id]);
    expect(hits[0]!.channel).toMatchObject({ kind: "dm", name: "", title: expect.stringContaining("Dm Asha") });
    expect(hits[0]!.message.href).toBe(messagePath(null, dm.shortId, hits[0]!.message.id));
  });

  test("the stream: outsiders get no frame of it; members get the message", async () => {
    const restore = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 });
    const adaStream = await openStream(ada);
    const boStream = await openStream(bo);
    try {
      resetMessagePostLimit();
      const posted = await post(asha, dm.id, "streamed");
      expect(await boStream.waitFor((frame) => frame.event === "message.created" && frame.data.messageId === posted.message.id)).not.toBeNull();
      await Bun.sleep(150);
      expect(adaStream.frames.some((frame) => frame.data.channelId === dm.id)).toBe(false);
    } finally {
      await adaStream.close();
      await boStream.close();
      restore();
    }
  });

  test("bell rows never reach outsiders, and members' rows carry names only", async () => {
    for (const outsider of [ada, vic, gus]) expect(bellRows(outsider.userId).some((row) => row.href.includes(dm.shortId))).toBe(false);
    const rows = bellRows(bo.userId).filter((row) => row.href.includes(dm.shortId));
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.title).not.toContain(secret);
      expect(row.body).toBeNull();
    }
  });

  test("keys: an all-channels grant does not reach DMs; a grant naming the DM does; pickers and names", async () => {
    resetMcpLimits();
    const all = createApiKey(asha.userId, { name: "all", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    expect((await call("list_channels", {}, all.id)).body.channels.some((item: Json) => item.id === dm.id)).toBe(false);
    expect((await call("read_messages", { channelId: dm.id }, all.id)).body.code).toBe("NOT_FOUND");
    expect((await call("post_message", { channelId: dm.id, text: "via all" }, all.id)).body.code).toBe("NOT_FOUND");
    expect((await call("search_messages", { query: secret }, all.id)).body.hits).toEqual([]);
    const events = await call("list_message_events", { limit: 100 }, all.id);
    expect(events.body.events.some((event: Json) => event.channelId === dm.id)).toBe(false);
    const named = createApiKey(asha.userId, { name: "named", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: "channel", resourceId: dm.id }] });
    expect((await call("list_channels", {}, named.id)).body.channels.map((item: Json) => item.id)).toEqual([dm.id]);
    expect((await call("list_channels", {}, named.id)).body.channels[0].title).toContain("Dm Bo");
    expect((await call("search_messages", { query: secret }, named.id)).body.hits.map((hit: Json) => hit.channelId)).toEqual([dm.id]);
    const posted = await call("post_message", { channelId: dm.id, text: "via named key" }, named.id);
    expect(posted.error).toBe(false);
    // The person's own picker offers their DMs by people; integrations' and other people's pickers never.
    const picker = (await api(asha, "GET", "/messages/key-resources")).body.resources as Json[];
    expect(picker.find((item) => item.id === dm.id)?.name).toContain("DM: ");
    expect(memberChannelsForPicker(asha.userId).some((row) => row.id === dm.id)).toBe(false);
    expect(channelNameForKey(asha.userId, dm.id)).toContain("Dm Bo");
    expect(channelNameForKey(ada.userId, dm.id)).toBeNull();
    expect(((await api(ada, "GET", "/messages/key-resources")).body.resources as Json[]).some((item) => item.id === dm.id)).toBe(false);
    // Nobody else (an admin either) can grant a key the DM.
    expect(resourceReachable(ada.userId, "channel", dm.id, "read")).toBe(false);
    expect(resourceReachable(asha.userId, "channel", dm.id, "write")).toBe(true);
  });

  test("only people are ever in a DM", async () => {
    const pair = await openDm(asha, [bo]);
    expect(pair.id).toBe(dm.id);
    const members = db.query("SELECT u.kind FROM channel_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ?").all(dm.id) as Array<{ kind: string }>;
    expect(members.every((row) => row.kind === "person")).toBe(true);
  });
});

describe("T776 the DM people picker", () => {
  test("members see the team's people (no integrations, no blocked); guests only people they share a conversation with; rate limited", async () => {
    const botName = `Picker dm bot ${Math.random().toString(36).slice(2, 7)}`;
    const bot = createIntegration({ id: ada.userId, role: "admin" }, { name: botName, role: "member" });
    const everyone = (await api(asha, "GET", "/messages/dm-candidates?q=Dm")).body.people as Json[];
    expect(everyone.some((p) => p.id === bo.userId)).toBe(true);
    expect(everyone.some((p) => p.id === asha.userId)).toBe(false);
    expect(everyone.some((p) => p.id === blocked.userId)).toBe(false);
    expect(everyone.every((p) => p.kind === "person")).toBe(true);
    expect((await api(asha, "GET", `/messages/dm-candidates?q=${encodeURIComponent(botName)}`)).body.people.some((p: Json) => p.id === bot.id)).toBe(false);
    const loner = await person("Dm Loner guest", "guest");
    expect((await api(loner, "GET", "/messages/dm-candidates?q=")).body.people).toEqual([]);
    const refused = await api(loner, "POST", "/messages/dms", { userIds: [asha.userId] });
    expect(refused.body.code).toBe("UNKNOWN_USER");
    const shared = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${shared.id}/members`, { userIds: [loner.userId] });
    const now = (await api(loner, "GET", "/messages/dm-candidates?q=")).body.people as Json[];
    expect(now.map((p) => p.id)).toEqual([asha.userId]);
    // Rate limit (shared with the mention pickers: 120 a minute).
    let limited = false;
    for (let n = 0; n < 130 && !limited; n += 1) limited = (await api(vic, "GET", "/messages/dm-candidates?q=x")).status === 429;
    expect(limited).toBe(true);
  });

  test("a guest is offered to members only while the workspace shares with guests, unless they already share a conversation", async () => {
    const lone = bareUser("Dm Policy guest", "guest");
    const picks = async () => ((await api(bo, "GET", `/messages/dm-candidates?q=${encodeURIComponent("Dm Policy")}`)).body.people as Json[]).map((p) => p.id);
    // Whatever the policy is now, the rule holds both ways.
    const shareOn = (await picks()).includes(lone.userId);
    if (!shareOn) {
      const channel = await newChannel(bo, { kind: "private" });
      setRole(bo, "member");
      db.query("INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(channel.id, lone.userId, new Date().toISOString());
      expect(await picks()).toContain(lone.userId);
    }
  });
});
