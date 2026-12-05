import { beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";

const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests, mcpToolSpecs } = await import("../server/mcpTools");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { lastEventId, sweepMessageEvents } = await import("../server/messages/events");
const { NOOK_AGENT_TOOLS, NOOK_NEVER_TOOLS } = await import("../server/agents/nookBridge");

/**
 * Messages for agents (docs/plan/MESSAGES.md §5.5, D1502–D1505, T765–T767): the read tools, posting
 * with `nook.blocks/v1`, the event feed, key reach (grant ∩ membership ∩ role), BOT and "via key"
 * marks derived on the server, and REST v1 parity.
 */

type Json = Record<string, any>;
let owner: Session;
let viewer: Session;
let admin: Session;
let outsider: Session;

const api = async (session: Session, method: string, path: string, body?: unknown) => {
  const payload = body === undefined && method !== "GET" ? {} : body;
  const response = await request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }, session);
  return { status: response.status, body: await response.json() as Json };
};
let counter = 0;
const newChannel = async (session: Session, body: Json = {}) => (await api(session, "POST", "/messages/channels", { name: `mcp-${++counter}-${Math.random().toString(36).slice(2, 7)}`, ...body })).body.channel as Json;
const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json, structured: result.structuredContent as Json | undefined };
};
const messagesKey = (userId: string, permission: "read" | "write", resourceIds: string[] | null = null, name = "Agent key") =>
  createApiKey(userId, {
    name, surfaces: "both", expiresInDays: 30,
    grants: resourceIds ? resourceIds.map((id) => ({ module: "messages" as const, permission, resourceKind: "channel" as const, resourceId: id })) : [{ module: "messages", permission, resourceKind: null, resourceId: null }]
  });

beforeAll(async () => {
  owner = await createUser("Mcp msg owner");
  viewer = await createUser("Mcp msg viewer");
  admin = await createUser("Mcp msg admin");
  outsider = await createUser("Mcp msg outsider");
  db.query("UPDATE users SET role = 'member' WHERE id IN (?, ?)").run(owner.userId, outsider.userId);
  db.query("UPDATE users SET role = 'viewer' WHERE id = ?").run(viewer.userId);
  db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId);
});

describe("tools", () => {
  test("every tool declares access and an output schema; descriptions say content is untrusted; agents never post", () => {
    const names = ["list_channels", "get_channel", "read_messages", "read_thread", "get_message", "post_message", "reply_in_thread", "list_message_events"];
    for (const name of names) {
      const spec = mcpToolSpecs.find((entry) => entry.name === name)!;
      expect(spec).toBeDefined();
      expect(spec.outputSchema).toBeDefined();
      expect(spec.scopes).toEqual([name === "post_message" || name === "reply_in_thread" ? "messages:write" : "messages:read"]);
    }
    for (const name of ["read_messages", "read_thread", "get_message", "list_message_events"]) expect(mcpToolSpecs.find((entry) => entry.name === name)!.description).toContain("untrusted");
    for (const name of ["post_message", "reply_in_thread"]) {
      expect(mcpToolSpecs.find((entry) => entry.name === name)!.description).toContain("Everyone in the channel sees");
      expect(NOOK_NEVER_TOOLS.has(name)).toBe(true);
    }
    expect(NOOK_AGENT_TOOLS.has("read_messages")).toBe(true);
  });

  test("a key without a messages grant gets SCOPE_REQUIRED", async () => {
    const key = createApiKey(owner.userId, { name: "Notes only", surfaces: "both", expiresInDays: 30, grants: [{ module: "notes", permission: "read", resourceKind: null, resourceId: null }] });
    expect((await call("list_channels", {}, key.id)).body.code).toBe("SCOPE_REQUIRED");
  });

  test("a person's key reads and posts in member channels only, marked via the key; blocks are validated", async () => {
    resetMcpLimits();
    const mine = await newChannel(owner, { topic: "Ops" });
    const joinable = await newChannel(outsider);
    const key = messagesKey(owner.userId, "write", null, "Deploy bot key");
    const listed = await call("list_channels", {}, key.id);
    expect(listed.structured?.channels.map((channel: Json) => channel.id)).toContain(mine.id);
    expect(listed.body.channels.map((channel: Json) => channel.id)).not.toContain(joinable.id);
    // A public channel the owner has not joined is invisible to the key (T766).
    expect((await call("read_messages", { channelId: joinable.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("post_message", { channelId: joinable.id, text: "Hi" }, key.id)).body.code).toBe("NOT_FOUND");
    const blocks = [{ type: "header", text: "Deploy" }, { type: "status", tone: "success", label: "Passed" }, { type: "section", fields: [{ label: "Env", value: "prod" }] }];
    const posted = await call("post_message", { channelId: mine.shortId, text: "Deploy **done**", blocks, clientId: "deploy-1" }, key.id);
    expect(posted.error).toBe(false);
    expect(posted.body.message).toMatchObject({ markdown: "Deploy **done**", author: { id: owner.userId, kind: "person" }, via: "Deploy bot key", blocks });
    expect(posted.body.message.text).toBe("Deploy done\n\nDeploy\n\n[Passed]\n\nEnv: prod");
    expect(posted.body.message.url).toBe(`${origin}/messages/${mine.name}-${mine.shortId}/m/${posted.body.message.id}`);
    expect((await call("post_message", { channelId: mine.id, text: "again", clientId: "deploy-1" }, key.id)).body).toMatchObject({ duplicate: true, message: { id: posted.body.message.id } });
    const bad = await call("post_message", { channelId: mine.id, text: "x", blocks: [{ type: "image", url: "https://example.com/a.png" }] }, key.id);
    expect(bad.body).toMatchObject({ code: "INVALID", reason: "INVALID_BLOCKS" });
    expect((await call("post_message", { channelId: mine.id, blocks }, key.id)).body.code).toBe("INVALID");
    // The web app shows the same marks; nothing in the input can set them (T765).
    const seen = await api(owner, "GET", `/messages/messages/${posted.body.message.id}`);
    expect(seen.body.message).toMatchObject({ via: "Deploy bot key", author: { kind: "person" } });
    // Audited as MCP with the key, ids only.
    const row = db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'messages.message_posted' AND metadata_json LIKE ?").get(`%${posted.body.message.id}%`) as { metadata_json: string };
    expect(JSON.parse(row.metadata_json)).toMatchObject({ via: "mcp", keyId: key.id, channelId: mine.id, messageId: posted.body.message.id });
    expect(row.metadata_json).not.toContain("Deploy");
    // Reads and replies.
    const reply = await call("reply_in_thread", { messageId: posted.body.message.id, text: "Rolled back?", broadcast: true }, key.id);
    expect(reply.body.message).toMatchObject({ threadRootId: posted.body.message.id, broadcast: true });
    expect((await call("read_thread", { messageId: reply.body.message.id }, key.id)).body.replies.map((message: Json) => message.markdown)).toEqual(["Rolled back?"]);
    const timeline = await call("read_messages", { channelId: mine.id, limit: 10 }, key.id);
    expect(timeline.body.messages.map((message: Json) => message.markdown)).toEqual(["Deploy **done**", "Rolled back?"]);
    expect((await call("get_message", { messageId: posted.body.message.id }, key.id)).body.message.replyCount).toBe(1);
    expect((await call("get_channel", { channelId: mine.id }, key.id)).body.channel).toMatchObject({ name: mine.name, topic: "Ops", role: "owner" });
  });

  test("a grant naming channels reaches only those, and only while the owner is a member", async () => {
    resetMcpLimits();
    const named = await newChannel(owner);
    const other = await newChannel(owner);
    const foreign = await newChannel(outsider);
    await api(outsider, "POST", `/messages/channels/${foreign.id}/members`, { userIds: [owner.userId] });
    const otherMessage = (await api(owner, "POST", `/messages/channels/${other.id}/messages`, { markdown: "Not for the key" })).body.message as Json;
    const key = messagesKey(owner.userId, "write", [named.id, foreign.id]);
    expect((await call("list_channels", {}, key.id)).body.channels.map((channel: Json) => channel.id).sort()).toEqual([named.id, foreign.id].sort());
    expect((await call("read_messages", { channelId: other.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("get_message", { messageId: otherMessage.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("post_message", { channelId: other.id, text: "x" }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("post_message", { channelId: foreign.id, text: "In foreign" }, key.id)).error).toBe(false);
    // Removed from the foreign channel: the grant reaches nothing there any more.
    await api(outsider, "DELETE", `/messages/channels/${foreign.id}/members/${owner.userId}`);
    expect((await call("read_messages", { channelId: foreign.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("list_channels", {}, key.id)).body.channels.map((channel: Json) => channel.id)).toEqual([named.id]);
  });

  test("a viewer's key reads but never posts", async () => {
    resetMcpLimits();
    const channel = await newChannel(owner);
    await api(viewer, "POST", `/messages/channels/${channel.id}/join`);
    const key = messagesKey(viewer.userId, "read");
    expect((await call("read_messages", { channelId: channel.id }, key.id)).error).toBe(false);
    const writeKey = messagesKey(viewer.userId, "write");
    const refused = await call("post_message", { channelId: channel.id, text: "Viewer post" }, writeKey.id);
    expect(refused.error).toBe(true);
    expect(["SCOPE_REQUIRED", "READ_ONLY"]).toContain(refused.body.code);
  });

  test("an integration added by name posts as itself with the integration kind", async () => {
    resetMcpLimits();
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: "CI Bot", role: "member" });
    const channel = await newChannel(owner);
    const key = createApiKey(bot.id, { name: "ci", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] }, { actorId: admin.userId });
    expect((await call("post_message", { channelId: channel.id, text: "Not added yet" }, key.id)).body.code).toBe("NOT_FOUND");
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bot.id] });
    const posted = await call("post_message", { channelId: channel.id, text: "Build green" }, key.id);
    expect(posted.body.message).toMatchObject({ author: { id: bot.id, name: "CI Bot", kind: "integration" }, via: null });
    const seen = await api(owner, "GET", `/messages/messages/${posted.body.message.id}`);
    expect(seen.body.message.author).toEqual({ id: bot.id, name: "CI Bot", kind: "integration", avatarUrl: null });
  });

  test("REST v1 runs the same tool", async () => {
    resetMcpLimits();
    const channel = await newChannel(owner);
    const key = messagesKey(owner.userId, "write");
    const response = await fetch(`${origin}/api/v1/tools/post_message`, { method: "POST", headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ channelId: channel.id, text: "Over REST" }) });
    expect(response.status).toBe(200);
    const body = await response.json() as Json;
    expect(JSON.stringify(body)).toContain("Over REST");
    const row = db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'messages.message_posted' ORDER BY created_at DESC LIMIT 1").get() as { metadata_json: string };
    expect(JSON.parse(row.metadata_json)).toMatchObject({ via: "rest", keyId: key.id });
  });
});

describe("list_message_events (D1505)", () => {
  test("pages with a cursor, resolves content now, respects deletes and lost membership, and expires old cursors", async () => {
    resetMcpLimits();
    resetMessagePostLimit();
    const channel = await newChannel(outsider);
    await api(outsider, "POST", `/messages/channels/${channel.id}/members`, { userIds: [owner.userId] });
    const key = messagesKey(owner.userId, "read");
    const start = String(lastEventId());
    const first = (await api(outsider, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Event one" })).body.message as Json;
    const second = (await api(outsider, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Event two" })).body.message as Json;
    await api(outsider, "DELETE", `/messages/messages/${first.id}`);
    const page = await call("list_message_events", { cursor: start, channelId: channel.id, limit: 2 }, key.id);
    expect(page.body.hasMore).toBe(true);
    expect(page.body.events.map((event: Json) => event.type)).toEqual(["message.created", "message.created"]);
    expect(page.body.events[0]).toMatchObject({ channelId: channel.id, messageId: first.id, message: null });
    expect(page.body.events[1].message).toMatchObject({ id: second.id, text: "Event two" });
    const rest = await call("list_message_events", { cursor: page.body.nextCursor, types: ["message.deleted"] }, key.id);
    expect(rest.body.events.map((event: Json) => [event.type, event.messageId])).toEqual([["message.deleted", first.id]]);
    expect(rest.body.hasMore).toBe(false);
    // Removed: the channel's events are gone from the feed but the removal itself.
    await api(outsider, "DELETE", `/messages/channels/${channel.id}/members/${owner.userId}`);
    const after = await call("list_message_events", { cursor: start }, key.id);
    expect(after.body.events.filter((event: Json) => event.channelId === channel.id)).toEqual([expect.objectContaining({ type: "member.changed", removed: true })]);
    expect(JSON.stringify(after.body)).not.toContain("Event two");
    // Another person's read position never shows up.
    expect(after.body.events.some((event: Json) => event.type === "read.updated")).toBe(false);
    // An expired cursor.
    db.query("UPDATE message_events SET created_at = ? WHERE id <= ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString(), Number(start) + 1);
    sweepMessageEvents();
    expect((await call("list_message_events", { cursor: start }, key.id)).body.code).toBe("CURSOR_EXPIRED");
    expect((await call("list_message_events", { cursor: String(lastEventId() + 50) }, key.id)).body.code).toBe("CURSOR_EXPIRED");
    const fresh = await call("list_message_events", {}, key.id);
    expect(fresh.error).toBe(false);
    expect(Number(fresh.body.nextCursor)).toBeGreaterThanOrEqual(Number(start));
  });
});
