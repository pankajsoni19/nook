import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";
import { cpuMs, cpuMsAsync, HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { markdownToText } = await import("../server/messages/service");
const { setSseTimingForTests } = await import("../server/longRequests");
const { lastEventId, setStreamCapsForTests, wakeStreams } = await import("../server/messages/events");
const { setStreamQueryProbeForTests } = await import("../server/messages/stream");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { resetTeamRateLimits } = await import("../server/team/routes");
const { resetKeyRouteLimits } = await import("../server/keyRoutes");
const { resetReactionRateLimit } = await import("../server/reactions/service");

/**
 * Messages MSG-A review fixes: a linear text projection and an edit rate limit, the stream cursor past
 * other channels' rows, the last-owner rule with blocked owners and the ownership claim, clientId
 * per surface, the integration picker without an admin bypass, and the stream, reaction, key-reach,
 * session, CSRF, and Origin cases the first suite left out.
 */

type Json = Record<string, any>;
let owner: Session;
let member: Session;
let other: Session;
let viewer: Session;
let admin: Session;
let channelAdmin: Session;

const api = async (session: Session | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const payload = body === undefined && method !== "GET" ? {} : body;
  const response = await request(path, { method, headers, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }, session ?? undefined);
  const text = await response.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json as Json, headers: response.headers };
};
let counter = 0;
const uniqueName = (base: string) => `${base}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;
async function newChannel(session: Session, body: Json = {}) {
  const created = await api(session, "POST", "/messages/channels", { name: uniqueName("rev"), ...body });
  expect(created.status).toBe(201);
  return created.body.channel as Json;
}
async function post(session: Session, channelId: string, markdown: string, extra: Json = {}) {
  const posted = await api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, ...extra });
  expect([200, 201]).toContain(posted.status);
  return posted.body.message as Json;
}
const setRole = (session: Session, role: string) => db.query("UPDATE users SET role = ? WHERE id = ?").run(role, session.userId);
const block = (userId: string) => db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), userId);
const unblock = (userId: string) => db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(userId);
const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};

beforeAll(async () => {
  owner = await createUser("Rev owner");
  member = await createUser("Rev member");
  other = await createUser("Rev other");
  viewer = await createUser("Rev viewer");
  admin = await createUser("Rev admin");
  channelAdmin = await createUser("Rev channel admin");
  for (const session of [owner, member, other]) setRole(session, "member");
  setRole(viewer, "viewer");
  setRole(admin, "admin");
  setRole(channelAdmin, "admin");
});

describe("text projection and edits (ReDoS)", () => {
  const pathological = {
    brackets: "[".repeat(40_000),
    parens: "(".repeat(40_000),
    stars: "*".repeat(40_000),
    backticks: "`".repeat(40_000),
    images: "![".repeat(20_000),
    linkOpeners: "[](".repeat(13_333),
    labels: "[a](".repeat(10_000),
    trailingSpaces: `${" ".repeat(39_998)}x`,
    numbered: "1".repeat(40_000)
  };

  test("the projection keeps links' labels and drops marks", () => {
    expect(markdownToText("# Title\n- [x](https://a.example) and ![i](u)\n**bold** `code` ~~gone~~")).toBe("Title\nx and i\nbold code gone");
  });

  test("every pathological body projects in linear time", () => {
    for (const [name, body] of Object.entries(pathological)) {
      const used = cpuMs(() => markdownToText(body));
      if (used > 50) throw new Error(`${name}: ${used.toFixed(0)} ms of CPU`);
    }
  });

  test("40,000-character pathological bodies post and edit within a CPU budget", async () => {
    const channel = await newChannel(owner);
    for (const [name, body] of Object.entries(pathological)) {
      resetMessagePostLimit();
      let status: number[] = [];
      const used = await cpuMsAsync(async () => {
        const posted = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: body });
        const edited = await api(owner, "PATCH", `/messages/messages/${posted.body.message.id}`, { markdown: `${body.slice(0, -1)}!` });
        status = [posted.status, edited.status];
      });
      expect(status).toEqual([201, 200]);
      // The quadratic patterns took about 2 s each on these; linear ones take a few ms.
      if (used > 400) throw new Error(`${name}: ${used.toFixed(0)} ms of CPU for a post and an edit`);
    }
  }, HEAVY_TEST_TIMEOUT_MS);

  test("edits are rate limited like posts: 429 with Retry-After, in their own window", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    const message = await post(owner, channel.id, "Edit me");
    for (let index = 0; index < 30; index += 1) {
      expect((await api(owner, "PATCH", `/messages/messages/${message.id}`, { markdown: `Edit ${index}` })).status).toBe(200);
    }
    const limited = await api(owner, "PATCH", `/messages/messages/${message.id}`, { markdown: "One too many" });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(limited.body).toMatchObject({ code: "RATE_LIMITED" });
    // Posting has its own window.
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Still posting" })).status).toBe(201);
    resetMessagePostLimit();
  });
});

describe("owners", () => {
  test("an owner removes or demotes a blocked co-owner; the last live owner still cannot leave", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner, { kind: "private", memberIds: [member.userId, other.userId] });
    const path = `/messages/channels/${channel.id}/members`;
    expect((await api(owner, "PATCH", `${path}/${member.userId}`, { role: "owner" })).status).toBe(200);
    expect((await api(owner, "PATCH", `${path}/${other.userId}`, { role: "owner" })).status).toBe(200);
    block(member.userId);
    block(other.userId);
    try {
      expect((await api(owner, "PATCH", `${path}/${member.userId}`, { role: "member" })).status).toBe(200);
      expect((await api(owner, "DELETE", `${path}/${other.userId}`)).status).toBe(200);
      // A blocked co-owner never counts as the one who remains.
      expect((await api(owner, "POST", `/messages/channels/${channel.id}/leave`)).body.code).toBe("LAST_OWNER");
      expect((await api(owner, "PATCH", `${path}/${owner.userId}`, { role: "member" })).body.code).toBe("LAST_OWNER");
    } finally {
      unblock(member.userId);
      unblock(other.userId);
    }
  });

  test("with no live owner, the longest-standing manager (else member who can write) claims ownership", async () => {
    resetMessagePostLimit();
    // Joined in order: viewer, other, member. member becomes a manager.
    const channel = await newChannel(owner, { kind: "private", memberIds: [viewer.userId] });
    const path = `/messages/channels/${channel.id}/members`;
    await Bun.sleep(5);
    await api(owner, "POST", path, { userIds: [other.userId] });
    await Bun.sleep(5);
    await api(owner, "POST", path, { userIds: [member.userId] });
    expect((await api(owner, "PATCH", `${path}/${member.userId}`, { role: "manager" })).status).toBe(200);
    // While the owner is live, nobody claims.
    expect((await api(member, "PATCH", `${path}/${member.userId}`, { role: "owner" })).body.code).toBe("NOT_OWNER");
    block(owner.userId);
    try {
      // A longer-standing member yields to a manager; an admin outside the private channel sees nothing.
      expect((await api(other, "PATCH", `${path}/${other.userId}`, { role: "owner" })).body.code).toBe("NOT_OWNER");
      expect((await api(admin, "PATCH", `${path}/${admin.userId}`, { role: "owner" })).status).toBe(404);
      const claimed = await api(member, "PATCH", `${path}/${member.userId}`, { role: "owner" });
      expect(claimed.status).toBe(200);
      expect(claimed.body.member).toMatchObject({ user: { id: member.userId }, role: "owner" });
      expect(db.query("SELECT 1 FROM audit_log WHERE event_type = 'messages.owner_claimed' AND actor_id = ?").get(member.userId)).not.toBeNull();
      // The new owner may now remove the blocked one.
      expect((await api(member, "DELETE", `${path}/${owner.userId}`)).status).toBe(200);
    } finally {
      unblock(owner.userId);
    }

    // No manager: the longest-standing member with the team role admin or member (never a viewer).
    const second = await newChannel(owner, { kind: "private", memberIds: [viewer.userId] });
    const secondPath = `/messages/channels/${second.id}/members`;
    await Bun.sleep(5);
    await api(owner, "POST", secondPath, { userIds: [other.userId] });
    block(owner.userId);
    try {
      expect((await api(viewer, "PATCH", `${secondPath}/${viewer.userId}`, { role: "owner" })).status).toBe(403);
      expect((await api(other, "PATCH", `${secondPath}/${other.userId}`, { role: "owner" })).status).toBe(200);
    } finally {
      unblock(owner.userId);
    }
  });
});

describe("clientId per surface", () => {
  test("a repeat is a duplicate only from the surface that sent it; another surface gets CLIENT_ID_REUSED", async () => {
    resetMessagePostLimit();
    resetMcpLimits();
    const channel = await newChannel(owner);
    const key = createApiKey(owner.userId, { name: "Surface key", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const otherKey = createApiKey(owner.userId, { name: "Other key", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const first = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Web", clientId: "same-1" });
    expect(first.status).toBe(201);
    const again = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Web", clientId: "same-1" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, message: { id: first.body.message.id } });
    const viaKey = await call("post_message", { channelId: channel.id, text: "Key", clientId: "same-1" }, key.id);
    expect(viaKey.error).toBe(true);
    expect(viaKey.body.reason ?? viaKey.body.details?.reason).toBe("CLIENT_ID_REUSED");

    const keyFirst = await call("post_message", { channelId: channel.id, text: "Key", clientId: "same-2" }, key.id);
    expect(keyFirst.error).toBe(false);
    const keyAgain = await call("post_message", { channelId: channel.id, text: "Key", clientId: "same-2" }, key.id);
    expect(keyAgain.body).toMatchObject({ duplicate: true, message: { id: keyFirst.body.message.id } });
    expect((await call("post_message", { channelId: channel.id, text: "Key", clientId: "same-2" }, otherKey.id)).error).toBe(true);
    const web = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Web", clientId: "same-2" });
    expect(web.status).toBe(409);
    expect(web.body.code).toBe("CLIENT_ID_REUSED");
  });
});

describe("integration key picker (T761)", () => {
  test("lists only channels the acting admin can read, and a grant naming another is refused like an unknown id", async () => {
    resetTeamRateLimits();
    resetKeyRouteLimits();
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: `Picker bot ${uniqueName("b")}`, role: "member" });
    const hidden = await newChannel(channelAdmin, { kind: "private", memberIds: [bot.id] });
    const open = await newChannel(channelAdmin, { kind: "public", memberIds: [bot.id] });
    const path = `/team/integrations/${bot.id}/resources?module=messages`;
    const seenByOutsider = await api(admin, "GET", path);
    expect(seenByOutsider.status).toBe(200);
    const outsiderIds = seenByOutsider.body.resources.map((item: Json) => item.value);
    expect(outsiderIds).toContain(`channel:${open.id}`);
    expect(outsiderIds).not.toContain(`channel:${hidden.id}`);
    expect(JSON.stringify(seenByOutsider.body)).not.toContain(hidden.name);
    expect((await api(channelAdmin, "GET", path)).body.resources.map((item: Json) => item.value)).toContain(`channel:${hidden.id}`);

    const grant = (id: string) => [{ module: "messages", permission: "write", resources: [{ kind: "channel", id }] }];
    const create = (session: Session, id: string, password = "not the password") =>
      api(session, "POST", `/team/integrations/${bot.id}/keys`, { name: "Picker key", surfaces: "mcp", expiresInDays: 30, grants: grant(id), password });
    // Refused before the password is checked, the same as an id that does not exist.
    const refused = await create(admin, hidden.id);
    expect(refused.status).toBe(404);
    expect(refused.body.code).toBe("RESOURCE_NOT_FOUND");
    const unknown = await create(admin, crypto.randomUUID());
    expect([unknown.status, unknown.body.code]).toEqual([404, "RESOURCE_NOT_FOUND"]);
    // A channel the admin can read gets as far as the password check.
    expect((await create(admin, open.id)).status).toBe(401);
    expect((await create(channelAdmin, hidden.id)).status).toBe(401);
  });

  test("regression (MSG-A docs review): the integration's key detail names a private channel only to an admin who can read it", async () => {
    resetTeamRateLimits();
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: `Detail bot ${uniqueName("b")}`, role: "member" });
    const hidden = await newChannel(channelAdmin, { kind: "private", memberIds: [bot.id] });
    const open = await newChannel(channelAdmin, { kind: "public", memberIds: [bot.id] });
    const key = createApiKey(bot.id, { name: "Two channels", surfaces: "both", expiresInDays: 30, grants: [
      { module: "messages", permission: "write", resourceKind: "channel", resourceId: hidden.id },
      { module: "messages", permission: "write", resourceKind: "channel", resourceId: open.id }
    ] });
    const names = (body: Json) => Object.fromEntries((body.key.grants as Json[]).map((grant) => [grant.resource.id, grant.resource.name]));
    // An admin outside the private channel: its id and kind stay (the grant is still visible), its name does not.
    const outsider = await api(admin, "GET", `/team/integrations/${bot.id}/keys/${key.id}`);
    expect(outsider.status).toBe(200);
    expect(names(outsider.body)).toEqual({ [hidden.id]: null, [open.id]: `#${open.name}` });
    expect(JSON.stringify(outsider.body)).not.toContain(hidden.name);
    const detail = await api(admin, "GET", `/team/integrations/${bot.id}`);
    expect(JSON.stringify(detail.body)).not.toContain(hidden.name);
    expect(JSON.stringify(detail.body)).toContain(open.name);
    // An admin in the channel sees both names.
    const insider = await api(channelAdmin, "GET", `/team/integrations/${bot.id}/keys/${key.id}`);
    expect(names(insider.body)).toEqual({ [hidden.id]: `#${hidden.name}`, [open.id]: `#${open.name}` });
  });
});

/** Opens GET /api/messages/events and collects frames until closed. */
type Frame = { id: string | null; event: string; data: Json };
async function openStream(session: Session, options: { after?: number } = {}) {
  const controller = new AbortController();
  const response = await fetch(`${origin}/api/messages/events${options.after !== undefined ? `?after=${options.after}` : ""}`, { headers: { Cookie: session.cookie, Origin: origin }, signal: controller.signal });
  const frames: Frame[] = [];
  let buffer = "";
  let ended = false;
  const pump = (async () => {
    if (!response.body || response.status !== 200) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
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
      await Bun.sleep(20);
    }
    return null;
  };
  return { response, frames, waitFor, ended: () => ended, abort: () => controller.abort(), close: async () => { controller.abort(); await pump; } };
}

describe("event stream", () => {
  let restoreTiming: () => void;
  beforeAll(() => { restoreTiming = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 }); });
  afterAll(() => restoreTiming());

  test("after other channels' events, the stream's next query starts at the log's head", async () => {
    resetMessagePostLimit();
    const mine = await newChannel(member, { kind: "private" });
    const theirs = await newChannel(other, { kind: "private" });
    const afters: number[] = [];
    setStreamQueryProbeForTests((userId, after) => { if (userId === member.userId) afters.push(after); });
    const stream = await openStream(member);
    try {
      const at = new Date().toISOString();
      const insert = db.query("INSERT INTO message_events (channel_id, type, actor_id, target_user_id, created_at) VALUES (?, 'channel.updated', ?, NULL, ?)");
      db.transaction(() => { for (let index = 0; index < 500; index += 1) insert.run(theirs.id, other.userId, at); })();
      wakeStreams();
      const head = lastEventId();
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !afters.some((after) => after < head)) await Bun.sleep(10);
      await Bun.sleep(50);
      afters.length = 0;
      const message = await post(member, mine.id, "After the noise");
      expect(await stream.waitFor((frame) => frame.event === "message.created" && frame.data.messageId === message.id)).not.toBeNull();
      // The scan after the post began at the head, not at the cursor before the 500 rows.
      expect(afters.length).toBeGreaterThan(0);
      expect(Math.min(...afters)).toBeGreaterThanOrEqual(head);
      expect(stream.frames.some((frame) => frame.data.channelId === theirs.id)).toBe(false);
    } finally {
      setStreamQueryProbeForTests(null);
      await stream.close();
    }
  });

  test("a blocked person's stream ends with event: gone", async () => {
    const stream = await openStream(other);
    try {
      block(other.userId);
      expect(await stream.waitFor((frame) => frame.event === "gone")).not.toBeNull();
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && !stream.ended()) await Bun.sleep(20);
      expect(stream.ended()).toBe(true);
    } finally {
      unblock(other.userId);
      await stream.close();
    }
  });

  test("a client's abort releases its slot, so a full person opens another", async () => {
    const restore = setStreamCapsForTests({ perUser: 2 });
    const first = await openStream(viewer);
    const second = await openStream(viewer);
    try {
      const refused = await openStream(viewer);
      expect(refused.response.status).toBe(429);
      second.abort();
      let reopened: Awaited<ReturnType<typeof openStream>> | null = null;
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const attempt = await openStream(viewer);
        if (attempt.response.status === 200) { reopened = attempt; break; }
        await Bun.sleep(25);
      }
      expect(reopened).not.toBeNull();
      await reopened!.close();
    } finally {
      await first.close();
      await second.close();
      restore();
    }
  });

  test("reaction.changed frames reach members only", async () => {
    resetMessagePostLimit();
    resetReactionRateLimit();
    const channel = await newChannel(owner, { kind: "private", memberIds: [member.userId] });
    const message = await post(owner, channel.id, "React to me");
    const memberStream = await openStream(member);
    const adminStream = await openStream(admin);
    try {
      expect((await request(`/reactions/message/${message.id}/thumbs_up`, { method: "PUT", headers: { "Content-Type": "application/json" } }, owner)).status).toBe(200);
      const frame = await memberStream.waitFor((item) => item.event === "reaction.changed" && item.data.messageId === message.id);
      expect(frame?.data).toMatchObject({ type: "reaction.changed", channelId: channel.id, reactions: [{ emoji: "thumbs_up", count: 1 }] });
      await Bun.sleep(150);
      expect(adminStream.frames.some((item) => item.data.channelId === channel.id)).toBe(false);
    } finally {
      await memberStream.close();
      await adminStream.close();
    }
  });
});

describe("key reach by grant", () => {
  test("a grant naming channel A never reaches channel B's messages, threads, or events", async () => {
    resetMessagePostLimit();
    resetMcpLimits();
    const a = await newChannel(owner);
    const b = await newChannel(owner);
    const start = lastEventId();
    const inA = await post(owner, a.id, "In A");
    const inB = await post(owner, b.id, "In B");
    await post(owner, b.id, "B reply", { threadRootId: inB.id });
    const key = createApiKey(owner.userId, { name: "A only", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: "channel", resourceId: a.id }] });
    expect((await call("get_message", { messageId: inB.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("read_thread", { messageId: inB.id }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("reply_in_thread", { messageId: inB.id, text: "Sneaky" }, key.id)).body.code).toBe("NOT_FOUND");
    expect((await call("get_message", { messageId: inA.id }, key.id)).error).toBe(false);
    const events = await call("list_message_events", { cursor: String(start) }, key.id);
    expect(events.error).toBe(false);
    const channels = new Set(events.body.events.map((event: Json) => event.channelId));
    expect(channels.has(a.id)).toBe(true);
    expect(channels.has(b.id)).toBe(false);
  });
});

describe("session, CSRF, and Origin (T771)", () => {
  test("the event stream needs a session", async () => {
    const response = await fetch(`${origin}/api/messages/events`, { headers: { Origin: origin } });
    expect(response.status).toBe(401);
    await response.body?.cancel();
  });

  test("every mutation route refuses a request without the CSRF token or from a foreign Origin", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner, { kind: "private", memberIds: [member.userId] });
    const message = await post(owner, channel.id, "Guarded");
    const routes: Array<[string, string, Json]> = [
      ["POST", "/messages/channels", { name: uniqueName("csrf") }],
      ["PATCH", `/messages/channels/${channel.id}`, { topic: "x" }],
      ["POST", `/messages/channels/${channel.id}/members`, { userIds: [other.userId] }],
      ["PATCH", `/messages/channels/${channel.id}/members/${member.userId}`, { role: "manager" }],
      ["DELETE", `/messages/channels/${channel.id}/members/${member.userId}`, {}],
      ["POST", `/messages/channels/${channel.id}/join`, {}],
      ["POST", `/messages/channels/${channel.id}/leave`, {}],
      ["POST", `/messages/channels/${channel.id}/messages`, { markdown: "x" }],
      ["POST", `/messages/channels/${channel.id}/read`, { seq: 1 }],
      ["POST", `/messages/channels/${channel.id}/unread`, { seq: 1 }],
      ["PATCH", `/messages/messages/${message.id}`, { markdown: "y" }],
      ["DELETE", `/messages/messages/${message.id}`, {}]
    ];
    for (const [method, path, body] of routes) {
      const noToken = await api(owner, method, path, body, { "X-CSRF-Token": "" });
      const foreign = await api(owner, method, path, body, { Origin: "https://attacker.example" });
      if (noToken.status !== 403 || foreign.status !== 403) throw new Error(`${method} ${path}: no token ${noToken.status}, foreign Origin ${foreign.status}`);
    }
    // Nothing changed.
    expect((await api(owner, "GET", `/messages/messages/${message.id}`)).body.message.markdown).toBe("Guarded");
  });
});
