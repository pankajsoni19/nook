import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, origin, type Session } from "./support/harness";
import { api, newChannel, openDm, person, post, uniqueName, type Json } from "./support/messagesKit";

const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { lastEventId, sweepMessageEvents } = await import("../server/messages/events");
const { setFeedTimingForTests, setFeedCapsForTests, openFeedSlots } = await import("../server/messages/keyFeed");
const { setSseTimingForTests } = await import("../server/longRequests");
const { restActiveRequests } = await import("../server/restV1");

/**
 * The feed held open (docs/plan/MESSAGES.md §9.2, D1572, T789): `list_message_events({wait})` and
 * `GET /api/v1/messages/events` re-check the key and its reach while open, have their own slot pool,
 * and never take a tool-call slot. Bots in DMs (D1573): who may open one, and what an integration's
 * key reaches.
 */

let owner: Session;
let member: Session;
let admin: Session;
let viewer: Session;
let restoreTiming: () => void;
let restoreSse: () => void;

const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};
const keyFor = (userId: string, permission: "read" | "write" = "read", actorId?: string, resourceIds: string[] | null = null) => createApiKey(userId, {
  name: uniqueName("feed key"), surfaces: "both", expiresInDays: 30,
  grants: resourceIds ? resourceIds.map((id) => ({ module: "messages" as const, permission, resourceKind: "channel" as const, resourceId: id })) : [{ module: "messages", permission, resourceKind: null, resourceId: null }]
}, actorId ? { actorId } : {});

type Frame = { id: string | null; event: string; data: Json };
async function openKeyStream(token: string, query = "") {
  const controller = new AbortController();
  const response = await fetch(`${origin}/api/v1/messages/events${query}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
  const frames: Frame[] = [];
  let ended = false;
  const pump = (async () => {
    if (!response.body || response.status !== 200) { ended = true; return; }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const lines = chunk.split("\n");
          const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
          if (!event) continue;
          frames.push({ id: lines.find((line) => line.startsWith("id: "))?.slice(4) ?? null, event, data: JSON.parse(lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}") });
        }
      }
    } catch { /* aborted */ }
    ended = true;
  })();
  const waitFor = async (predicate: (frame: Frame) => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const found = frames.find(predicate);
      if (found) return found;
      await Bun.sleep(15);
    }
    return null;
  };
  const waitEnded = async (ms = 3000) => {
    const end = Date.now() + ms;
    while (!ended && Date.now() < end) await Bun.sleep(15);
    return ended;
  };
  return { response, frames, waitFor, waitEnded, close: async () => { controller.abort(); await pump; } };
}

beforeAll(async () => {
  owner = await person("Feed owner");
  member = await person("Feed member");
  admin = await person("Feed admin", "admin");
  viewer = await person("Feed viewer", "viewer");
  // Short holds and re-checks, so the tests run in milliseconds.
  restoreTiming = setFeedTimingForTests({ secondMs: 100 });
  restoreSse = setSseTimingForTests({ pingMs: 100, accessCheckMs: 100 });
});
afterAll(() => { restoreTiming(); restoreSse(); });
beforeEach(() => { resetMcpLimits(); resetMessagePostLimit(); });

describe("T789: list_message_events with wait", () => {
  test("returns at once when events exist, early when one arrives, and empty with the same cursor at the timeout", async () => {
    const channel = await newChannel(owner);
    const key = keyFor(owner.userId);
    const cursor = String(lastEventId());
    // Empty at the timeout (2 "seconds" of 100 ms).
    const started = Date.now();
    const idle = await call("list_message_events", { cursor, wait: 2 }, key.id);
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    expect(idle.body).toEqual({ events: [], nextCursor: cursor, hasMore: false });
    // An event while waiting ends the wait early.
    const waiting = call("list_message_events", { cursor, wait: 25 }, key.id);
    await Bun.sleep(50);
    expect(openFeedSlots(key.id)).toBe(1);
    await post(owner, channel.id, "wake up");
    const woken = await waiting;
    expect(woken.body.events.map((event: Json) => event.type)).toContain("message.created");
    expect(openFeedSlots(key.id)).toBe(0);
    // Events already there: no wait at all.
    const now = Date.now();
    expect((await call("list_message_events", { cursor, wait: 25 }, key.id)).body.events.length).toBeGreaterThan(0);
    expect(Date.now() - now).toBeLessThan(1000);
  });

  test("an event the key may not see does not end the wait; a key revoked while waiting gets an empty page", async () => {
    const mine = await newChannel(owner);
    const elsewhere = await newChannel(member);
    const key = keyFor(owner.userId);
    const cursor = String(lastEventId());
    const waiting = call("list_message_events", { cursor, wait: 4 }, key.id);
    await Bun.sleep(30);
    await post(member, elsewhere.id, "not for the owner's key");
    await Bun.sleep(30);
    db.query("UPDATE mcp_api_keys SET revoked_at = ? WHERE id = ?").run(new Date().toISOString(), key.id);
    await post(owner, mine.id, "after the revoke");
    expect((await waiting).body.events).toEqual([]);
  });

  test("two holds per key; a third is RATE_LIMITED; tool calls are still served while two wait", async () => {
    const key = keyFor(owner.userId);
    const cursor = String(lastEventId());
    const held = [call("list_message_events", { cursor, wait: 5 }, key.id), call("list_message_events", { cursor, wait: 5 }, key.id)];
    await Bun.sleep(30);
    const third = await call("list_message_events", { cursor, wait: 5 }, key.id);
    expect([third.error, third.body.code]).toEqual([true, "RATE_LIMITED"]);
    expect((await call("list_channels", {}, key.id)).error).toBe(false);
    await Promise.all(held);
  });

  test("REST: a long-poll takes no REST slot", async () => {
    const key = keyFor(owner.userId);
    const cursor = String(lastEventId());
    const waiting = fetch(`${origin}/api/v1/tools/list_message_events`, { method: "POST", headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ cursor, wait: 3 }) });
    await Bun.sleep(60);
    expect(restActiveRequests()).toBe(0);
    expect(openFeedSlots(key.id)).toBe(1);
    expect((await waiting).status).toBe(200);
  });
});

describe("T789: GET /api/v1/messages/events", () => {
  test("streams events as frames with the cursor as id; resumes by cursor; a block_action reaches its card's author", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const key = keyFor(owner.userId, "write");
    const stream = await openKeyStream(key.token);
    expect(stream.response.status).toBe(200);
    expect(stream.response.headers.get("content-type")).toContain("text/event-stream");
    const posted = await post(owner, channel.id, "first");
    const frame = await stream.waitFor((item) => item.event === "message.created" && item.data.messageId === posted.message.id);
    expect(frame?.id).toBe(frame?.data.id);
    expect(frame?.data.message.text).toBe("first");
    const card = await call("post_message", { channelId: channel.id, text: "Card", blocks: [{ type: "actions", elements: [{ type: "button", text: "Go", actionId: "go", value: "v1" }] }] }, key.id);
    await api(member, "POST", `/messages/messages/${card.body.message.id}/actions`, { actionId: "go" });
    const click = await stream.waitFor((item) => item.event === "block_action");
    expect(click?.data).toMatchObject({ actionId: "go", value: "v1", user: { id: member.userId } });
    await stream.close();
    // Resume after the first frame: the later ones come again, the first does not.
    const resumed = await openKeyStream(key.token, `?cursor=${frame!.id}`);
    expect(await resumed.waitFor((item) => item.event === "block_action")).not.toBeNull();
    expect(resumed.frames.some((item) => item.data.messageId === posted.message.id && item.event === "message.created")).toBe(false);
    await resumed.close();
    // A filter by type and channel.
    const filtered = await openKeyStream(key.token, `?cursor=${frame!.id}&types=block_action&channelId=${channel.id}`);
    expect(await filtered.waitFor((item) => item.event === "block_action")).not.toBeNull();
    expect(filtered.frames.every((item) => item.event === "block_action")).toBe(true);
    await filtered.close();
  });

  test("an expired cursor gets reset; bad input is refused; no messages:read is 403", async () => {
    const key = keyFor(owner.userId);
    const channel = await newChannel(owner);
    await post(owner, channel.id, "to be swept");
    db.query("UPDATE message_events SET created_at = '2000-01-01T00:00:00.000Z' WHERE id <= ?").run(lastEventId());
    sweepMessageEvents();
    await post(owner, channel.id, "keeps the log non-empty");
    const stream = await openKeyStream(key.token, "?cursor=1");
    expect(await stream.waitFor((item) => item.event === "reset")).not.toBeNull();
    await stream.close();
    expect((await fetch(`${origin}/api/v1/messages/events?types=nope`, { headers: { Authorization: `Bearer ${key.token}` } })).status).toBe(400);
    expect((await fetch(`${origin}/api/v1/messages/events?channelId=${crypto.randomUUID()}`, { headers: { Authorization: `Bearer ${key.token}` } })).status).toBe(404);
    const other = createApiKey(owner.userId, { name: uniqueName("tasks"), surfaces: "both", expiresInDays: 30, grants: [{ module: "tasks", permission: "read", resourceKind: null, resourceId: null }] });
    expect((await fetch(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${other.token}` } })).status).toBe(403);
    expect((await fetch(`${origin}/api/v1/messages/events`, { method: "POST", headers: { Authorization: `Bearer ${key.token}` } })).status).toBe(405);
  });

  test("a revoked or expired key, or one whose owner is blocked (paused), ends the stream with gone; lost reach of a named channel too", async () => {
    for (const column of ["revoked_at", "expires_at", "blocked"]) {
      const holder = column === "blocked" ? await person("Feed blocked") : owner;
      const key = keyFor(holder.userId);
      const stream = await openKeyStream(key.token);
      await Bun.sleep(30);
      if (column === "blocked") db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), holder.userId);
      else db.query(`UPDATE mcp_api_keys SET ${column} = ? WHERE id = ?`).run(new Date(Date.now() - 1000).toISOString(), key.id);
      expect(await stream.waitFor((item) => item.event === "gone", 2000)).not.toBeNull();
      expect(await stream.waitEnded()).toBe(true);
      await stream.close();
    }
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const key = keyFor(member.userId);
    const stream = await openKeyStream(key.token, `?channelId=${channel.id}`);
    await Bun.sleep(30);
    await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${member.userId}`);
    await post(owner, channel.id, "after removal");
    expect(await stream.waitFor((item) => item.event === "gone", 2000)).not.toBeNull();
    expect(stream.frames.some((item) => item.event === "message.created" && item.data.message?.text === "after removal")).toBe(false);
    await stream.close();
  });

  test("slots: 2 per key, the instance cap; tool calls still served while two streams are open", async () => {
    const key = keyFor(owner.userId);
    const one = await openKeyStream(key.token);
    const two = await openKeyStream(key.token);
    const three = await fetch(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${key.token}` } });
    expect(three.status).toBe(429);
    expect(three.headers.get("Retry-After")).toBe("5");
    const tool = await fetch(`${origin}/api/v1/tools/list_channels`, { method: "POST", headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" }, body: "{}" });
    expect(tool.status).toBe(200);
    await one.close();
    await two.close();
    await Bun.sleep(150);
    const restore = setFeedCapsForTests({ perInstance: 0 });
    try {
      expect((await fetch(`${origin}/api/v1/messages/events`, { headers: { Authorization: `Bearer ${keyFor(member.userId).token}` } })).status).toBe(429);
    } finally {
      restore();
    }
  });
});

describe("bots in DMs (D1573)", () => {
  test("admins and members may open a 1:1 DM with an integration; viewers and guests may not; never a group; candidates list bots apart", async () => {
    const name = uniqueName("Helper bot");
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name, role: "member" });
    const opened = await api(member, "POST", "/messages/dms", { userIds: [bot.id] });
    expect(opened.status).toBe(201);
    expect(opened.body.channel.kind).toBe("dm");
    expect((await api(admin, "POST", "/messages/dms", { userIds: [bot.id] })).status).toBe(201);
    expect((await api(viewer, "POST", "/messages/dms", { userIds: [bot.id] })).body.code).toBe("UNKNOWN_USER");
    const group = await api(member, "POST", "/messages/dms", { userIds: [bot.id, owner.userId] });
    expect([group.status, group.body.code]).toEqual([400, "BOT_DM_ONE_TO_ONE"]);
    const candidates = await api(member, "GET", `/messages/dm-candidates?q=${encodeURIComponent(name.slice(0, 10))}`);
    expect(candidates.body.bots.map((item: Json) => item.id)).toContain(bot.id);
    expect(candidates.body.people.map((item: Json) => item.id)).not.toContain(bot.id);
    expect((await api(viewer, "GET", `/messages/dm-candidates?q=${encodeURIComponent(name.slice(0, 10))}`)).body.bots).toEqual([]);
    // A blocked integration cannot be picked.
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), bot.id);
    expect((await api(owner, "POST", "/messages/dms", { userIds: [bot.id] })).body.code).toBe("UNKNOWN_USER");
    db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(bot.id);
  });

  test("the integration's all-conversations key reaches its own DMs (read, post, events, search); a person's all-channels key does not reach their DMs", async () => {
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: uniqueName("Answer bot"), role: "member" });
    const botKey = keyFor(bot.id, "write", admin.userId);
    const dm = (await api(member, "POST", "/messages/dms", { userIds: [bot.id] })).body.channel as Json;
    const cursor = String(lastEventId());
    await post(member, dm.id, "hello zebrafish bot");
    const events = (await call("list_message_events", { cursor }, botKey.id)).body.events as Json[];
    expect(events.some((event) => event.type === "message.created" && event.channelId === dm.id)).toBe(true);
    expect((await call("read_messages", { channelId: dm.id }, botKey.id)).body.messages.at(-1).text).toBe("hello zebrafish bot");
    expect((await call("post_message", { channelId: dm.id, text: "Hi! How can I help?" }, botKey.id)).error).toBe(false);
    expect((await call("search_messages", { query: "zebrafish" }, botKey.id)).body.hits.length).toBe(1);
    expect(((await call("list_channels", {}, botKey.id)).body.channels as Json[]).some((channel) => channel.id === dm.id)).toBe(true);
    // A person's key with all channels still does not reach the person's DMs (D1549).
    const personKey = keyFor(member.userId);
    expect((await call("read_messages", { channelId: dm.id }, personKey.id)).body.code).toBe("NOT_FOUND");
    // Another integration's key does not reach this DM.
    const other = createIntegration({ id: admin.userId, role: "admin" }, { name: uniqueName("Other bot"), role: "member" });
    expect((await call("read_messages", { channelId: dm.id }, keyFor(other.id, "read", admin.userId).id)).body.code).toBe("NOT_FOUND");
  });

  test("an admin managing the bot's keys sees no DM names", async () => {
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: uniqueName("Quiet bot"), role: "member" });
    keyFor(bot.id, "read", admin.userId);
    await openDm(member, [{ userId: bot.id } as Session]);
    const keys = await api(admin, "GET", `/team/integrations/${bot.id}`);
    expect(keys.status).toBe(200);
    expect(JSON.stringify(keys.body)).not.toContain("DM:");
    expect(JSON.stringify(keys.body)).not.toContain("Feed member");
    const picker = await api(admin, "GET", `/team/integrations/${bot.id}/resources?module=messages`);
    expect(picker.status).toBe(200);
    expect(JSON.stringify(picker.body)).not.toContain("DM:");
    expect(JSON.stringify(picker.body)).not.toContain("Feed member");
  });
});
