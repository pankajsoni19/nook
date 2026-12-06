import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { api, newChannel, openStream, person, uniqueName, type Json } from "./support/messagesKit";

const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests, mcpToolSpecs } = await import("../server/mcpTools");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetCardLimits } = await import("../server/messages/cards");
const { lastEventId } = await import("../server/messages/events");
const { parseMessageBlocks, blocksToText, BLOCK_TYPES } = await import("../shared/messageBlocks");
const { MESSAGES_AGENT_TOOLS } = await import("../server/messages/mcp");

/**
 * Interactive cards (docs/plan/MESSAGES.md §9.1, D1570, D1571): the `actions` block, a click recorded
 * from the STORED card and addressed to the card's author only (T787), and `update_message` limited to
 * messages its owner posted with a key (T788).
 */

let owner: Session;
let member: Session;
let viewer: Session;
let outsider: Session;
let admin: Session;

const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};
const keyFor = (userId: string, permission: "read" | "write" = "write", actorId?: string) => createApiKey(userId, {
  name: uniqueName("card key"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission, resourceKind: null, resourceId: null }]
}, actorId ? { actorId } : {});
const card = (extra: Json[] = []) => [
  { type: "header", text: "Deploy 42" },
  { type: "actions", elements: [
    { type: "button", text: "Approve", actionId: "approve", value: "run-42:approve", style: "primary" },
    { type: "button", text: "Reject", actionId: "reject", value: "run-42:reject", style: "danger", confirm: { title: "Reject?", text: "The run stops." } },
    { type: "link", text: "Logs", url: "https://ci.example.test/run/42" }
  ] },
  ...extra
];
const clicksFor = async (keyId: string, after: string) => (await call("list_message_events", { cursor: after, types: ["block_action"] }, keyId)).body.events as Json[];

beforeAll(async () => {
  owner = await person("Card owner");
  member = await person("Card member");
  viewer = await person("Card viewer", "viewer");
  outsider = await person("Card outsider");
  admin = await person("Card admin", "admin");
});
beforeEach(() => { resetMcpLimits(); resetMessagePostLimit(); resetCardLimits(); });

describe("the actions block (nook.blocks/v1, additive)", () => {
  test("buttons and links validate strictly; actionIds are unique; caps per block and per message", () => {
    expect(BLOCK_TYPES).toContain("actions");
    expect(parseMessageBlocks(card()).ok).toBe(true);
    const bad = (blocks: unknown) => parseMessageBlocks(blocks).ok;
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "A", actionId: "a b" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "A", actionId: "a", extra: 1 }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "A", actionId: "x".repeat(65) }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "x".repeat(76), actionId: "a" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "A", actionId: "a", value: "v".repeat(2001) }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "link", text: "L", url: "http://plain.test" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "link", text: "L", url: "javascript:alert(1)" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "link", text: "L", url: "https://user:pw@x.test" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "select", text: "S" }] }])).toBe(false);
    expect(bad([{ type: "actions", elements: Array.from({ length: 6 }, (_, index) => ({ type: "button", text: "B", actionId: `b${index}` })) }])).toBe(false);
    expect(bad([{ type: "actions", elements: [{ type: "button", text: "A", actionId: "same" }] }, { type: "actions", elements: [{ type: "button", text: "B", actionId: "same" }] }])).toBe(false);
    const many = Array.from({ length: 6 }, (_, block) => ({ type: "actions", elements: Array.from({ length: 5 }, (_, index) => ({ type: "button", text: "B", actionId: `b${block}-${index}` })) }));
    expect(bad(many)).toBe(false);
    expect(bad(many.slice(0, 5))).toBe(true);
    expect(blocksToText(card() as never)).toContain("[Approve] [Reject] [Logs]");
  });

  test("a person in the app cannot post buttons; a key can; the agent tools describe them", async () => {
    const channel = await newChannel(owner);
    const { postMessage } = await import("../server/messages/service");
    expect(() => postMessage({ userId: owner.userId }, channel.id, { markdown: "x", blocks: card() })).toThrow();
    const key = keyFor(owner.userId);
    const posted = await call("post_message", { channelId: channel.id, text: "Approve the deploy?", blocks: card() }, key.id);
    expect(posted.error).toBe(false);
    expect(posted.body.message.blocks[1].elements[0]).toMatchObject({ type: "button", actionId: "approve", value: "run-42:approve" });
    const spec = mcpToolSpecs.find((item) => item.name === "post_message")!;
    expect(String(spec.inputSchema.shape.blocks.description)).toContain("block_action");
    expect(MESSAGES_AGENT_TOOLS.never).toContain("update_message");
  });
});

describe("T787: a click is recorded from the stored card and reaches the card's author only", () => {
  test("the value comes from the stored card; a replay is a new event with the clicker; sentTo names the author", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, viewer.userId] });
    const key = keyFor(owner.userId);
    const posted = (await call("post_message", { channelId: channel.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    const before = String(lastEventId());
    // The browser sends only the actionId; a value it adds is refused as an unknown key.
    expect((await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve", value: "forged" })).status).toBe(400);
    const clicked = await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" });
    expect(clicked.status).toBe(200);
    expect(clicked.body).toEqual({ ok: true, sentTo: expect.stringContaining("Card owner") });
    // A viewer who is a member may click (read-only write).
    expect((await api(viewer, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "reject" })).status).toBe(200);
    expect((await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" })).status).toBe(200);
    const events = await clicksFor(key.id, before);
    expect(events.map((event) => [event.actionId, event.value, event.user.id])).toEqual([
      ["approve", "run-42:approve", member.userId], ["reject", "run-42:reject", viewer.userId], ["approve", "run-42:approve", member.userId]
    ]);
    expect(events[0]).toMatchObject({ type: "block_action", channelId: channel.id, messageId: posted.id, threadRootId: null, at: expect.any(String) });
    // The view never says who clicked.
    const view = await api(member, "GET", `/messages/messages/${posted.id}`);
    expect(JSON.stringify(view.body)).not.toContain("block_action");
    expect(JSON.stringify(view.body.message)).not.toContain(viewer.userId);
  });

  test("non-member, deleted message, a person's typed message, unknown actionId: one 404; archived: CHANNEL_ARCHIVED", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const key = keyFor(owner.userId);
    const posted = (await call("post_message", { channelId: channel.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    const typed = (await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "typed" })).body.message as Json;
    const answers = [
      await api(outsider, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" }),
      await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "nope" }),
      await api(member, "POST", `/messages/messages/${typed.id}/actions`, { actionId: "approve" }),
      await api(member, "POST", `/messages/messages/${crypto.randomUUID()}/actions`, { actionId: "approve" })
    ];
    for (const answer of answers) expect([answer.status, answer.body]).toEqual([404, { error: "Not found", code: "NOT_FOUND" }]);
    // A public channel's reader who is not a member cannot click either.
    const open = await newChannel(owner);
    const openCard = (await call("post_message", { channelId: open.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    expect((await api(outsider, "POST", `/messages/messages/${openCard.id}/actions`, { actionId: "approve" })).status).toBe(404);
    expect((await api(owner, "DELETE", `/messages/messages/${openCard.id}`)).status).toBe(200);
    expect((await api(owner, "POST", `/messages/messages/${openCard.id}/actions`, { actionId: "approve" })).status).toBe(404);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/archive`)).status).toBe(200);
    const archived = await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" });
    expect([archived.status, archived.body.code]).toEqual([403, "CHANNEL_ARCHIVED"]);
  });

  test("only the posting identity's keys that still reach it see the click: not another integration, not a person's all-channels key, not the browser stream", async () => {
    const botName = uniqueName("Card bot");
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: botName, role: "member" });
    const other = createIntegration({ id: admin.userId, role: "admin" }, { name: uniqueName("Other bot"), role: "member" });
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bot.id, other.id, member.userId] });
    const botKey = keyFor(bot.id, "write", admin.userId);
    const botSecondKey = keyFor(bot.id, "read", admin.userId);
    const otherKey = keyFor(other.id, "read", admin.userId);
    const personKey = keyFor(owner.userId, "read");
    const posted = (await call("post_message", { channelId: channel.id, text: "Bot card", blocks: card() }, botKey.id)).body.message as Json;
    const before = String(lastEventId());
    const stream = await openStream(member);
    await stream.waitFor((frame) => frame.event === "message.created", 300);
    expect((await api(member, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" })).body.sentTo).toBe(botName);
    expect((await clicksFor(botKey.id, before)).length).toBe(1);
    expect((await clicksFor(botSecondKey.id, before)).length).toBe(1);
    expect(await clicksFor(otherKey.id, before)).toEqual([]);
    expect(await clicksFor(personKey.id, before)).toEqual([]);
    // Without a types filter too: the other keys' pages hold no block_action.
    for (const keyId of [otherKey.id, personKey.id]) {
      expect(((await call("list_message_events", { cursor: before }, keyId)).body.events as Json[]).some((event) => event.type === "block_action")).toBe(false);
    }
    await Bun.sleep(150);
    expect(stream.frames.some((frame) => frame.event === "block_action" || JSON.stringify(frame.data).includes("run-42:approve"))).toBe(false);
    await stream.close();
    // The bot leaves: its keys no longer see the conversation's clicks.
    await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${bot.id}`);
    const later = await clicksFor(botKey.id, before);
    expect(later.every((event) => event.removed === true)).toBe(true);
  });

  test("rate limits: 10 per 10 s per person, 30 per minute per message", async () => {
    const channel = await newChannel(owner);
    const people = await Promise.all(Array.from({ length: 4 }, (_, index) => person(`Clicker ${index}`)));
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: people.map((item) => item.userId) });
    const key = keyFor(owner.userId);
    const posted = (await call("post_message", { channelId: channel.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    for (let index = 0; index < 10; index += 1) expect((await api(people[0]!, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" })).status).toBe(200);
    const limited = await api(people[0]!, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" });
    expect([limited.status, limited.body.code]).toEqual([429, "RATE_LIMITED"]);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    for (const clicker of people.slice(1)) for (let index = 0; index < 10; index += 1) await api(clicker, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "reject" });
    // 10 + 30 tries on one message: the message's 30 a minute is used up.
    const fresh = await person("Clicker late");
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [fresh.userId] });
    expect((await api(fresh, "POST", `/messages/messages/${posted.id}/actions`, { actionId: "approve" })).status).toBe(429);
  });
});

describe("T788: update_message", () => {
  test("own key-posted message: text and card replaced, no (edited) mark, an update event, any key of the owner; audited", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const key = keyFor(owner.userId);
    const second = keyFor(owner.userId);
    const posted = (await call("post_message", { channelId: channel.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    const before = lastEventId();
    const updated = await call("update_message", { messageId: posted.id, text: "Approved by Card member", blocks: [{ type: "status", tone: "success", label: "Approved" }] }, second.id);
    expect(updated.error).toBe(false);
    expect(updated.body).toMatchObject({ changed: true, message: { text: expect.stringContaining("Approved by"), editedAt: null, updatedAt: expect.any(String) } });
    expect(updated.body.message.blocks).toEqual([{ type: "status", tone: "success", label: "Approved" }]);
    const event = db.query("SELECT type FROM message_events WHERE id > ? AND message_id = ?").all(before, posted.id) as Array<{ type: string }>;
    expect(event.map((row) => row.type)).toEqual(["message.updated"]);
    const audit = db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'messages.message_updated' ORDER BY rowid DESC LIMIT 1").get() as { metadata_json: string } | null;
    expect(audit?.metadata_json ?? "").toContain(posted.id);
    expect(audit?.metadata_json ?? "").toContain(second.id);
    // blocks: [] removes the card; text kept when omitted.
    const cleared = await call("update_message", { messageId: posted.id, blocks: [] }, key.id);
    expect(cleared.body.message).toMatchObject({ blocks: null, markdown: "Approved by Card member" });
    expect((await call("update_message", { messageId: posted.id, text: "   " }, key.id)).error).toBe(true);
    expect((await call("update_message", { messageId: posted.id }, key.id)).body.code).toBe("INVALID");
  });

  test("refused: an app-typed message, another identity's, after losing reach, archived; nothing deletes", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const key = keyFor(owner.userId);
    const memberKey = keyFor(member.userId);
    const typed = (await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "typed in the app" })).body.message as Json;
    const own = (await call("post_message", { channelId: channel.id, text: "by key" }, key.id)).body.message as Json;
    expect((await call("update_message", { messageId: typed.id, text: "rewritten" }, key.id)).body.code).toBe("OWNER_ONLY");
    expect((await call("update_message", { messageId: own.id, text: "hijack" }, memberKey.id)).body.code).toBe("OWNER_ONLY");
    const named = createApiKey(owner.userId, { name: uniqueName("named"), surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: "channel", resourceId: (await newChannel(owner)).id }] });
    expect((await call("update_message", { messageId: own.id, text: "out of reach" }, named.id)).body.code).toBe("NOT_FOUND");
    expect(mcpToolSpecs.some((spec) => /delete/.test(spec.name) && spec.scopes.includes("messages:write"))).toBe(false);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/archive`)).status).toBe(200);
    const archived = await call("update_message", { messageId: own.id, text: "late" }, key.id);
    expect([archived.body.code, archived.body.reason]).toEqual(["READ_ONLY", "CHANNEL_ARCHIVED"]);
  });

  test("mentions in updated text notify nobody new", async () => {
    const channel = await newChannel(owner);
    const target = await createUser("Card mention target");
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [target.userId] });
    const key = keyFor(owner.userId);
    const own = (await call("post_message", { channelId: channel.id, text: "status" }, key.id)).body.message as Json;
    const bells = () => (db.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND module = 'messages'").get(target.userId) as { n: number }).n;
    const before = bells();
    await call("update_message", { messageId: own.id, text: `ping @[T](user:${target.userId})` }, key.id);
    expect(bells()).toBe(before);
    expect((db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(own.id) as { n: number }).n).toBe(0);
  });

  test("a forward keeps a card's links, not its buttons", async () => {
    const channel = await newChannel(owner);
    const target = await newChannel(owner);
    const key = keyFor(owner.userId);
    const posted = (await call("post_message", { channelId: channel.id, text: "Approve?", blocks: card() }, key.id)).body.message as Json;
    const forwarded = await api(owner, "POST", `/messages/messages/${posted.id}/forward`, { targets: [target.id] });
    expect(forwarded.status).toBe(201);
    const blocks = forwarded.body.messages[0].forward.blocks as Json[];
    expect(blocks.find((block) => block.type === "actions")!.elements).toEqual([{ type: "link", text: "Logs", url: "https://ci.example.test/run/42" }]);
  });
});
