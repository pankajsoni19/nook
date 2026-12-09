import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { channelLevel, channelRow, readableChannelSql } = await import("../server/messages/access");
const { resetReactionRateLimit } = await import("../server/reactions/service");
const { setSseTimingForTests } = await import("../server/longRequests");
const { setStreamCapsForTests, sweepMessageEvents, lastEventId } = await import("../server/messages/events");
const { registeredMigrationIds } = await import("../server/migrations");
const { searchScope } = await import("../server/searchRegistry");
const { createIntegration } = await import("../server/team/serviceAccounts");

/**
 * Messages, wave MSG-A (docs/plan/MESSAGES.md §5, D1500–D1522): migration 172, the access matrix
 * (T760–T762), channels and members, posting (idempotency, sequence, threads, broadcast, caps, rate
 * limit), edit and delete (tombstone and wipe, T769), unread state (T768), reactions, search, and the
 * event stream (T763, T770).
 */

type Json = Record<string, any>;
let owner: Session;
let member: Session;
let viewer: Session;
let guest: Session;
let admin: Session;
let outsider: Session;

const api = async (session: Session | null, method: string, path: string, body?: unknown) => {
  const payload = body === undefined && method !== "GET" ? {} : body;
  const response = await request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }, session ?? undefined);
  const text = await response.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json as Json, headers: response.headers };
};

let counter = 0;
const uniqueName = (base: string) => `${base}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;

async function newChannel(session: Session, body: Json = {}) {
  const created = await api(session, "POST", "/messages/channels", { name: uniqueName("chan"), ...body });
  expect(created.status).toBe(201);
  return created.body.channel as Json;
}
async function post(session: Session, channelId: string, markdown: string, extra: Json = {}) {
  const posted = await api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, ...extra });
  expect([200, 201]).toContain(posted.status);
  return posted.body.message as Json;
}
const setRole = (session: Session, role: string) => db.query("UPDATE users SET role = ? WHERE id = ?").run(role, session.userId);

beforeAll(async () => {
  owner = await createUser("Msg owner");
  member = await createUser("Msg member");
  viewer = await createUser("Msg viewer");
  guest = await createUser("Msg guest");
  admin = await createUser("Msg admin");
  outsider = await createUser("Msg outsider");
  for (const session of [owner, member, outsider]) setRole(session, "member");
  setRole(viewer, "viewer");
  setRole(guest, "guest");
  setRole(admin, "admin");
});

describe("migration 172", () => {
  test("is registered and its tables refuse bad rows", () => {
    expect(registeredMigrationIds).toContain(172);
    expect(registeredMigrationIds.at(-1)).toBeGreaterThanOrEqual(178);
    for (const table of ["channels", "channel_members", "message_seq", "messages", "message_events"]) {
      expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)).not.toBeNull();
    }
    const at = new Date().toISOString();
    const id = Bun.randomUUIDv7();
    // Names: lower case, digits, - and _ only; the kind CHECK lists all four kinds; DMs may have no name.
    expect(() => db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'public', 'Bad Name', ?, ?)").run(id, at, at)).toThrow();
    expect(() => db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'room', 'room', ?, ?)").run(id, at, at)).toThrow();
    expect(() => db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'public', NULL, ?, ?)").run(id, at, at)).toThrow();
    db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'dm', NULL, ?, ?)").run(id, at, at);
    const named = Bun.randomUUIDv7();
    db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'group_dm', 'mig-unique', ?, ?)").run(named, at, at);
    // A live name is unique.
    expect(() => db.query("INSERT INTO channels (id, kind, name, created_at, updated_at) VALUES (?, 'public', 'mig-unique', ?, ?)").run(Bun.randomUUIDv7(), at, at)).toThrow();
    // Text caps, JSON caps, client id uniqueness, the tombstone wipe.
    const base = "INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, client_id, body_md, blocks_json, system_json, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    const seq = () => 900_000_000 + Math.floor(Math.random() * 1_000_000);
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, null, "x".repeat(40_001), null, null, at, null)).toThrow();
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, null, "x", "{not json", null, at, null)).toThrow();
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, null, "x", JSON.stringify(["a".repeat(70_000)]), null, at, null)).toThrow();
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "system", null, null, "", null, null, at, null)).toThrow();
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, null, "kept", null, null, at, at)).toThrow();
    db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, "same-client", "a", null, null, at, null);
    expect(() => db.query(base).run(Bun.randomUUIDv7(), seq(), id, "user", owner.userId, "same-client", "b", null, null, at, null)).toThrow();
    expect(() => db.query("INSERT INTO message_events (channel_id, type, created_at) VALUES (?, 'read.updated', ?)").run(id, at)).toThrow();
    // Purge: deleting the channel takes its messages and events with it.
    db.query("DELETE FROM channels WHERE id IN (?, ?)").run(id, named);
    expect(db.query("SELECT COUNT(*) AS count FROM messages WHERE channel_id = ?").get(id)).toEqual({ count: 0 });
  });
});

describe("channels", () => {
  test("create, read by id, short id, and friendly segment; names are checked and unique", async () => {
    const name = uniqueName("general");
    const channel = await newChannel(owner, { name, topic: "Everything" });
    expect(channel).toMatchObject({ name, kind: "public", topic: "Everything", memberCount: 1, you: { role: "owner", level: "owner", canPost: true, canManage: true, canChangeRoles: true } });
    expect(channel.href).toBe(`/messages/${name}-${channel.shortId}`);
    for (const ref of [channel.id, channel.shortId, channel.href.split("/").pop()]) expect((await api(member, "GET", `/messages/channels/${ref}`)).body.channel.you).toMatchObject({ level: "read", canJoin: true, canPost: false, lastReadSeq: null });
    expect((await api(owner, "POST", "/messages/channels", { name })).body.code).toBe("NAME_TAKEN");
    expect((await api(owner, "POST", "/messages/channels", { name: "Has Spaces" })).body.code).toBe("INVALID_NAME");
    expect((await api(viewer, "POST", "/messages/channels", { name: uniqueName("v") })).status).toBe(403);
    expect((await api(guest, "POST", "/messages/channels", { name: uniqueName("g") })).status).toBe(403);
  });

  test("rename and topic need a manager, use the revision, and leave a system message", async () => {
    const channel = await newChannel(owner);
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    expect((await api(member, "PATCH", `/messages/channels/${channel.id}`, { topic: "Mine" })).body.code).toBe("NOT_MANAGER");
    const stale = await api(owner, "PATCH", `/messages/channels/${channel.id}`, { topic: "New", expectedRevision: channel.revision + 5 });
    expect(stale).toMatchObject({ status: 409, body: { code: "CHANNEL_CHANGED" } });
    const renamed = uniqueName("renamed");
    const patched = await api(owner, "PATCH", `/messages/channels/${channel.id}`, { name: renamed, topic: "New", expectedRevision: channel.revision });
    expect(patched.body.channel).toMatchObject({ name: renamed, topic: "New", revision: channel.revision + 1 });
    const page = await api(member, "GET", `/messages/channels/${channel.id}/messages`);
    expect(page.body.messages.at(-1)).toMatchObject({ kind: "system", system: { type: "renamed", from: channel.name, to: renamed, actor: { id: owner.userId } } });
  });

  test("join, leave, add, remove, roles, and the last owner", async () => {
    const channel = await newChannel(owner, { kind: "private" });
    expect((await api(member, "POST", `/messages/channels/${channel.id}/join`)).status).toBe(404);
    const added = await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, viewer.userId] });
    expect(added.body.added.map((entry: Json) => entry.user.id).sort()).toEqual([member.userId, viewer.userId].sort());
    // A member of a private channel cannot add people; a viewer cannot be made a manager.
    expect((await api(member, "POST", `/messages/channels/${channel.id}/members`, { userIds: [outsider.userId] })).body.code).toBe("NOT_MANAGER");
    expect((await api(owner, "PATCH", `/messages/channels/${channel.id}/members/${viewer.userId}`, { role: "manager" })).body.code).toBe("ROLE_NOT_ALLOWED");
    expect((await api(owner, "PATCH", `/messages/channels/${channel.id}/members/${member.userId}`, { role: "manager" })).body.member.role).toBe("manager");
    // A manager adds and removes, but cannot change roles or remove an owner.
    expect((await api(member, "POST", `/messages/channels/${channel.id}/members`, { userIds: [outsider.userId] })).status).toBe(200);
    expect((await api(member, "PATCH", `/messages/channels/${channel.id}/members/${outsider.userId}`, { role: "manager" })).body.code).toBe("NOT_OWNER");
    expect((await api(member, "DELETE", `/messages/channels/${channel.id}/members/${owner.userId}`)).body.code).toBe("NOT_OWNER");
    expect((await api(member, "DELETE", `/messages/channels/${channel.id}/members/${outsider.userId}`)).body).toEqual({ removed: true });
    expect((await api(outsider, "GET", `/messages/channels/${channel.id}`)).status).toBe(404);
    // The last owner cannot leave or step down; after another owner exists they can.
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/leave`)).body.code).toBe("LAST_OWNER");
    expect((await api(owner, "PATCH", `/messages/channels/${channel.id}/members/${owner.userId}`, { role: "member" })).body.code).toBe("LAST_OWNER");
    await api(owner, "PATCH", `/messages/channels/${channel.id}/members/${member.userId}`, { role: "owner" });
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/leave`)).body).toEqual({ removed: true });
    const members = await api(member, "GET", `/messages/channels/${channel.id}/members`);
    expect(members.body.members.map((entry: Json) => entry.user.id)).toEqual([member.userId, viewer.userId]);
    // Member lists never carry read positions (T768).
    expect(JSON.stringify(members.body)).not.toContain("lastRead");
    const timeline = await api(member, "GET", `/messages/channels/${channel.id}/messages`);
    expect(timeline.body.messages.map((message: Json) => message.system?.type)).toEqual(["added", "added", "removed", "left"]);
  });

  test("guests and integrations are added only by managers; guests see no directory", async () => {
    const integration = { userId: createIntegration({ id: admin.userId, role: "admin" }, { name: "Msg bot", role: "member" }).id };
    const channel = await newChannel(owner);
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    expect((await api(member, "POST", `/messages/channels/${channel.id}/members`, { userIds: [guest.userId] })).body.code).toBe("NOT_MANAGER");
    expect((await api(member, "POST", `/messages/channels/${channel.id}/members`, { userIds: [integration.userId] })).body.code).toBe("NOT_MANAGER");
    const addable = await api(member, "GET", `/messages/channels/${channel.id}/addable`);
    expect(addable.body.users.some((user: Json) => user.id === guest.userId || user.id === integration.userId)).toBe(false);
    const forOwner = await api(owner, "GET", `/messages/channels/${channel.id}/addable?q=msg`);
    expect(forOwner.body.users.find((user: Json) => user.id === integration.userId)).toMatchObject({ kind: "integration", avatarUrl: null });
    expect(forOwner.body.users.some((user: Json) => user.id === guest.userId)).toBe(true);
    expect(forOwner.body.users.some((user: Json) => user.id === member.userId)).toBe(false);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [guest.userId, integration.userId] })).status).toBe(200);
    // Guests: no browse list, no people picker.
    expect((await api(guest, "GET", "/messages/channels")).status).toBe(403);
    expect((await api(guest, "GET", `/messages/channels/${channel.id}/addable`)).status).toBe(403);
    expect((await api(viewer, "GET", `/messages/channels/${channel.id}/addable`)).status).toBe(403);
    // The integration reads only by membership: a public channel it was not added to is invisible.
    const other = await newChannel(owner);
    expect(channelLevel(channelRow(other.id), integration.userId)).toBe("none");
    expect(channelLevel(channelRow(channel.id), integration.userId)).toBe("post");
  });

  test("browse lists public channels by name with a keyset cursor; private ones never", async () => {
    const prefix = uniqueName("browse");
    for (const suffix of ["a", "b", "c"]) await newChannel(owner, { name: `${prefix}-${suffix}` });
    await newChannel(owner, { name: `${prefix}-secret`, kind: "private" });
    const first = await api(viewer, "GET", `/messages/channels?q=${prefix}`);
    expect(first.body.channels.map((channel: Json) => channel.name)).toEqual([`${prefix}-a`, `${prefix}-b`, `${prefix}-c`]);
    expect(first.body.channels[0]).toMatchObject({ joined: false, memberCount: 1 });
    const second = await api(viewer, "GET", `/messages/channels?q=${prefix}&cursor=${prefix}-a`);
    expect(second.body.channels.map((channel: Json) => channel.name)).toEqual([`${prefix}-b`, `${prefix}-c`]);
    expect((await api(admin, "GET", `/messages/channels?q=${prefix}-secret`)).body.channels).toEqual([]);
  });
});

describe("access matrix (T760–T762)", () => {
  test("4 roles × public/private × member/non-member/removed: every route answers as the predicate says", async () => {
    const roles: Array<[string, Session]> = [["admin", admin], ["member", outsider], ["viewer", viewer], ["guest", guest]];
    for (const kind of ["public", "private"] as const) {
      for (const [role, session] of roles) {
        for (const state of ["member", "non-member", "removed"] as const) {
          resetMessagePostLimit();
          resetReactionRateLimit();
          const channel = await newChannel(owner, { kind });
          const root = await post(owner, channel.id, "Root");
          await post(owner, channel.id, "Reply", { threadRootId: root.id });
          if (state !== "non-member") await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [session.userId] });
          if (state === "removed") await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${session.userId}`);
          const isMember = state === "member";
          const reads = isMember || (kind === "public" && role !== "guest");
          const label = `${kind}/${role}/${state}`;
          const reading = [
            await api(session, "GET", `/messages/channels/${channel.id}`),
            await api(session, "GET", `/messages/channels/${channel.shortId}/messages`),
            await api(session, "GET", `/messages/channels/${channel.id}/members`),
            await api(session, "GET", `/messages/messages/${root.id}`),
            await api(session, "GET", `/messages/messages/${root.id}/thread`)
          ];
          expect({ label, statuses: reading.map((response) => response.status) }).toEqual({ label, statuses: reading.map(() => reads ? 200 : 404) });
          for (const response of reading.filter((entry) => entry.status === 404)) expect(response.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
          const posted = await api(session, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Hi" });
          expect({ label, status: posted.status, code: posted.body.code }).toEqual({ label, status: isMember ? 201 : reads ? 403 : 404, code: isMember ? undefined : reads ? "NOT_A_MEMBER" : "NOT_FOUND" });
          const reacted = await request(`/reactions/message/${root.id}/thumbs_up`, { method: "PUT", headers: { "Content-Type": "application/json" } }, session);
          expect({ label, status: reacted.status }).toEqual({ label, status: isMember ? 200 : reads ? 403 : 404 });
          const read = await api(session, "POST", `/messages/channels/${channel.id}/read`, { seq: root.seq });
          expect({ label, status: read.status }).toEqual({ label, status: isMember ? 200 : reads ? 403 : 404 });
          // Listing: bootstrap holds only memberships; nobody sees a private channel they are not in.
          const boot = await api(session, "GET", "/messages/bootstrap");
          expect({ label, listed: boot.body.channels.some((entry: Json) => entry.id === channel.id) }).toEqual({ label, listed: isMember });
          const search = await searchScope("channels")!.search({ userId: session.userId, role: role as never, q: channel.name, limit: 5 });
          expect({ label, found: search.results.some((entry) => entry.id === channel.id) }).toEqual({ label, found: reads });
        }
      }
    }
  }, 60_000);

  test("the SQL predicate and channelLevel agree, and a blocked person reads nothing", async () => {
    const blocked = await createUser("Msg blocked");
    setRole(blocked, "member");
    const open = await newChannel(owner);
    const closed = await newChannel(owner, { kind: "private" });
    await api(owner, "POST", `/messages/channels/${closed.id}/members`, { userIds: [blocked.userId] });
    const sqlReadable = (userId: string) => (db.query(`SELECT c.id FROM channels c WHERE c.id IN (?, ?) AND ${readableChannelSql("c").replaceAll("$userId", "?3")}`).all(open.id, closed.id, userId) as Array<{ id: string }>).map((row) => row.id).sort();
    for (const session of [admin, outsider, viewer, guest, blocked]) {
      const levels = [open.id, closed.id].filter((id) => channelLevel(channelRow(id), session.userId) !== "none").sort();
      expect(sqlReadable(session.userId)).toEqual(levels);
    }
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
    expect(channelLevel(channelRow(closed.id), blocked.userId)).toBe("none");
    expect(channelLevel(channelRow(open.id), blocked.userId)).toBe("none");
    expect(sqlReadable(blocked.userId)).toEqual([]);
  });

  test("viewers join public channels and post there; guests never join; viewers never manage", async () => {
    const channel = await newChannel(owner);
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/join`)).body.channel.you).toMatchObject({ level: "post", canPost: true, canManage: false, canAddPeople: false });
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "From a viewer" })).status).toBe(201);
    expect((await api(guest, "POST", `/messages/channels/${channel.id}/join`)).status).toBe(403);
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/members`, { userIds: [outsider.userId] })).status).toBe(403);
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/leave`)).body).toEqual({ removed: true });
  });
});

describe("posting", () => {
  test("clientId makes a retry return the stored message; sequence numbers strictly increase", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    const first = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Once", clientId: "c-1" });
    const again = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Once (retry)", clientId: "c-1" });
    expect(first.status).toBe(201);
    expect(again).toMatchObject({ status: 200, body: { duplicate: true, message: { id: first.body.message.id, markdown: "Once", clientId: "c-1" } } });
    const other = await newChannel(owner);
    expect((await api(owner, "POST", `/messages/channels/${other.id}/messages`, { markdown: "Elsewhere", clientId: "c-1" })).body.code).toBe("CLIENT_ID_REUSED");
    const seqs: number[] = [first.body.message.seq];
    for (let index = 0; index < 5; index += 1) seqs.push((await post(owner, index % 2 ? channel.id : other.id, `#${index}`)).seq);
    for (let index = 1; index < seqs.length; index += 1) expect(seqs[index]!).toBeGreaterThan(seqs[index - 1]!);
    // Someone else's view never carries my client id.
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    const seen = await api(member, "GET", `/messages/channels/${channel.id}/messages`);
    expect(seen.body.messages.find((message: Json) => message.id === first.body.message.id).clientId).toBeNull();
  });

  test("threads are one level; broadcast replies show in the timeline; the root keeps counters", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    const root = await post(owner, channel.id, "Root");
    const reply = await post(member, channel.id, "First reply", { threadRootId: root.id });
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Deeper", threadRootId: reply.id })).body.code).toBe("THREAD_DEPTH");
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "Broadcast alone", broadcast: true })).status).toBe(400);
    await post(owner, channel.id, "Second reply, also to the channel", { threadRootId: root.id, broadcast: true });
    const timeline = await api(member, "GET", `/messages/channels/${channel.id}/messages`);
    const texts = timeline.body.messages.filter((message: Json) => message.kind === "user").map((message: Json) => message.markdown);
    expect(texts).toEqual(["Root", "Second reply, also to the channel"]);
    const rootView = timeline.body.messages.find((message: Json) => message.id === root.id);
    expect(rootView).toMatchObject({ replyCount: 2, replyUsers: [{ id: owner.userId }, { id: member.userId }] });
    const threadPage = await api(member, "GET", `/messages/messages/${reply.id}/thread`);
    expect(threadPage.body.root.id).toBe(root.id);
    expect(threadPage.body.replies.map((message: Json) => message.markdown)).toEqual(["First reply", "Second reply, also to the channel"]);
    expect(threadPage.body.replies[0].href).toBe(`${channel.href}/t/${root.id}`);
  });

  test("pages by before, after, and around; limits 50 by default and 100 at most", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    const seqs: number[] = [];
    for (let index = 0; index < 25; index += 1) {
      if (index === 20) resetMessagePostLimit();
      seqs.push((await post(owner, channel.id, `m${index}`)).seq);
    }
    const latest = await api(owner, "GET", `/messages/channels/${channel.id}/messages?limit=10`);
    expect(latest.body.messages.map((message: Json) => message.markdown)).toEqual(Array.from({ length: 10 }, (_, index) => `m${15 + index}`));
    expect(latest.body).toMatchObject({ hasMoreBefore: true, hasMoreAfter: false });
    const older = await api(owner, "GET", `/messages/channels/${channel.id}/messages?limit=10&before=${seqs[15]}`);
    expect(older.body.messages[0].markdown).toBe("m5");
    expect(older.body).toMatchObject({ hasMoreBefore: true, hasMoreAfter: true });
    const after = await api(owner, "GET", `/messages/channels/${channel.id}/messages?after=${seqs[22]}`);
    expect(after.body.messages.map((message: Json) => message.markdown)).toEqual(["m23", "m24"]);
    const around = await api(owner, "GET", `/messages/channels/${channel.id}/messages?around=${seqs[12]}&limit=4`);
    expect(around.body.messages.map((message: Json) => message.markdown)).toEqual(["m10", "m11", "m12", "m13"]);
    const capped = await api(owner, "GET", `/messages/channels/${channel.id}/messages?limit=500`);
    expect(capped.body.messages.length).toBe(25);
  });

  test("bodies are capped and 30 posts a minute per person get 429 with Retry-After (T770)", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "x".repeat(40_001) })).status).toBe(400);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "   " })).body.code).toBe("EMPTY");
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "x", blocks: [] })).status).toBe(400);
    resetMessagePostLimit();
    for (let index = 0; index < 30; index += 1) expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: `n${index}` })).status).toBe(201);
    const limited = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "one too many" });
    expect(limited).toMatchObject({ status: 429, body: { code: "RATE_LIMITED" } });
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    resetMessagePostLimit();
  });

  test("edit own only; delete wipes content, keeps a tombstone only while replies remain (T769)", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    const mine = await post(member, channel.id, "Typo");
    expect((await api(owner, "PATCH", `/messages/messages/${mine.id}`, { markdown: "Not yours" })).body.code).toBe("NOT_AUTHOR");
    const edited = await api(member, "PATCH", `/messages/messages/${mine.id}`, { markdown: "Fixed **now**" });
    expect(edited.body.message).toMatchObject({ markdown: "Fixed **now**", text: "Fixed now" });
    expect(edited.body.message.editedAt).not.toBeNull();
    // A plain delete removes the row.
    expect((await api(outsider, "DELETE", `/messages/messages/${mine.id}`)).status).toBe(403);
    expect((await api(member, "DELETE", `/messages/messages/${mine.id}`)).body).toEqual({ deleted: true });
    expect(db.query("SELECT 1 FROM messages WHERE id = ?").get(mine.id)).toBeNull();
    // A root with replies becomes an empty tombstone; its reactions go.
    const root = await post(member, channel.id, "Secret root");
    await request(`/reactions/message/${root.id}/thumbs_up`, { method: "PUT", headers: { "Content-Type": "application/json" } }, owner);
    const reply = await post(owner, channel.id, "A reply", { threadRootId: root.id });
    expect((await api(owner, "DELETE", `/messages/messages/${root.id}`)).status).toBe(200);
    const stored = db.query("SELECT body_md, blocks_json, text_fallback, deleted_at FROM messages WHERE id = ?").get(root.id) as Json;
    expect(stored).toMatchObject({ body_md: "", blocks_json: null, text_fallback: "" });
    expect(stored.deleted_at).not.toBeNull();
    expect(db.query("SELECT COUNT(*) AS count FROM reactions WHERE target_kind = 'message' AND target_id = ?").get(root.id)).toEqual({ count: 0 });
    const view = (await api(member, "GET", `/messages/messages/${root.id}`)).body.message;
    expect(view).toMatchObject({ deleted: true, markdown: "", text: "", blocks: null, replyCount: 1 });
    expect((await api(member, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "More", threadRootId: root.id })).status).toBe(404);
    // Its last reply going removes the tombstone too.
    expect((await api(owner, "DELETE", `/messages/messages/${reply.id}`)).status).toBe(200);
    expect(db.query("SELECT 1 FROM messages WHERE id IN (?, ?)").get(root.id, reply.id)).toBeNull();
    // The event log holds ids only.
    const events = db.query("SELECT * FROM message_events WHERE channel_id = ?").all(channel.id) as Json[];
    expect(JSON.stringify(events)).not.toContain("Secret root");
  });
});

describe("unread (T768)", () => {
  test("read moves forward only, unread moves back, my own posts count as read, and nobody sees another's position", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner);
    await api(member, "POST", `/messages/channels/${channel.id}/join`);
    const first = await post(owner, channel.id, "One");
    const second = await post(owner, channel.id, "Two");
    const summary = async (session: Session) => (await api(session, "GET", "/messages/bootstrap")).body.channels.find((entry: Json) => entry.id === channel.id);
    expect(await summary(member)).toMatchObject({ unread: true, mentionCount: 0 });
    expect(await summary(owner)).toMatchObject({ unread: false, lastReadSeq: second.seq });
    expect((await api(member, "POST", `/messages/channels/${channel.id}/read`, { seq: second.seq })).body).toEqual({ lastReadSeq: second.seq, unread: false, mentionCount: 0, hidden: false });
    expect((await api(member, "POST", `/messages/channels/${channel.id}/read`, { seq: first.seq })).body.lastReadSeq).toBe(second.seq);
    expect((await api(member, "POST", `/messages/channels/${channel.id}/unread`, { seq: second.seq })).body).toEqual({ lastReadSeq: second.seq - 1, unread: true, mentionCount: 0, hidden: false });
    // Every payload the owner can get about the channel is free of the member's read position.
    const ownerPayloads = [
      await api(owner, "GET", `/messages/channels/${channel.id}`), await api(owner, "GET", `/messages/channels/${channel.id}/members`),
      await api(owner, "GET", `/messages/channels/${channel.id}/messages`), await api(owner, "GET", "/messages/bootstrap")
    ];
    for (const payload of ownerPayloads) expect(JSON.stringify(payload.body)).not.toMatch(new RegExp(`"lastReadSeq":${second.seq - 1}\\b`));
  });
});

describe("reactions and search", () => {
  test("members react with the curated set through the shared route; reactions ride on the message", async () => {
    resetReactionRateLimit();
    const channel = await newChannel(owner);
    await api(viewer, "POST", `/messages/channels/${channel.id}/join`);
    const message = await post(owner, channel.id, "React to me");
    expect((await request(`/reactions/message/${message.id}/thumbs_up`, { method: "PUT", headers: { "Content-Type": "application/json" } }, viewer)).status).toBe(200);
    expect((await request(`/reactions/message/${message.id}/not_an_emoji`, { method: "PUT", headers: { "Content-Type": "application/json" } }, viewer)).status).toBe(400);
    const seen = (await api(owner, "GET", `/messages/messages/${message.id}`)).body.message;
    expect(seen.reactions).toEqual([{ emoji: "thumbs_up", count: 1, reacted: false, names: ["Msg viewer"], more: 0 }]);
    expect((await request(`/reactions/message/${message.id}/thumbs_up`, { method: "DELETE", headers: { "Content-Type": "application/json" } }, viewer)).status).toBe(200);
  });

  test("the channels search scope matches names and topics of readable channels only", async () => {
    const name = uniqueName("findme");
    const open = await newChannel(owner, { name, topic: "Weekly planning" });
    const closed = await newChannel(owner, { name: `${name}-private`, kind: "private" });
    const scope = searchScope("channels")!;
    const forMember = await scope.search({ userId: member.userId, role: "member", q: name, limit: 5 });
    expect(forMember.results.map((result) => result.id)).toEqual([open.id]);
    expect(forMember.results[0]).toMatchObject({ kind: "channel", title: `#${name}`, href: open.href, snippet: "Weekly planning" });
    expect((await scope.search({ userId: owner.userId, role: "member", q: name, limit: 5 })).results.map((result) => result.id)).toEqual([open.id, closed.id]);
    expect((await scope.search({ userId: member.userId, role: "member", q: "weekly planning", limit: 5 })).results.some((result) => result.id === open.id)).toBe(true);
  });
});

// ------------------------------------------------------------------ the stream

type Frame = { id: string | null; event: string; data: Json };

/** Opens GET /api/messages/events and collects frames until closed. */
async function openStream(session: Session, options: { after?: number; lastEventId?: number } = {}) {
  const controller = new AbortController();
  const headers: Record<string, string> = { Cookie: session.cookie, Origin: origin };
  if (options.lastEventId !== undefined) headers["Last-Event-ID"] = String(options.lastEventId);
  const response = await fetch(`${origin}/api/messages/events${options.after !== undefined ? `?after=${options.after}` : ""}`, { headers, signal: controller.signal });
  const frames: Frame[] = [];
  let buffer = "";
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
          const data = lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}";
          frames.push({ id: lines.find((line) => line.startsWith("id: "))?.slice(4) ?? null, event, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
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
  return { response, frames, waitFor, close: async () => { controller.abort(); await pump; } };
}

describe("event stream (D1507, T763, T770)", () => {
  let restoreTiming: () => void;
  beforeAll(() => { restoreTiming = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 }); });
  afterAll(() => restoreTiming());

  test("events reach members only, rendered for each; read state goes only to its owner", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner, { kind: "private" });
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const memberStream = await openStream(member);
    const adminStream = await openStream(admin);
    const ownerStream = await openStream(owner);
    try {
      expect(memberStream.response.headers.get("content-type")).toContain("text/event-stream");
      expect(memberStream.response.headers.get("cache-control")).toBe("no-store");
      const message = await post(owner, channel.id, "Live **text**");
      const created = await memberStream.waitFor((frame) => frame.event === "message.created" && frame.data.messageId === message.id);
      expect(created?.data).toMatchObject({ type: "message.created", channelId: channel.id, message: { markdown: "Live **text**", author: { id: owner.userId, kind: "person" }, clientId: null } });
      expect(Number(created!.id)).toBeGreaterThan(0);
      await api(member, "POST", `/messages/channels/${channel.id}/read`, { seq: message.seq });
      expect(await memberStream.waitFor((frame) => frame.event === "read.updated" && frame.data.channelId === channel.id)).not.toBeNull();
      await Bun.sleep(150);
      expect(adminStream.frames.some((frame) => frame.data.channelId === channel.id)).toBe(false);
      // The owner gets the message but never the member's read position.
      expect(ownerStream.frames.some((frame) => frame.event === "message.created" && frame.data.messageId === message.id)).toBe(true);
      // Posting read the channel for the owner (one frame, their own); the member's read is never sent to them.
      expect(ownerStream.frames.filter((frame) => frame.event === "read.updated" && frame.data.channelId === channel.id).map((frame) => frame.data)).toEqual([{ type: "read.updated", channelId: channel.id, lastReadSeq: message.seq, unread: false, mentionCount: 0, hidden: false, channel: expect.objectContaining({ id: channel.id, lastReadSeq: message.seq, unread: false, mentionCount: 0 }) }]);
    } finally {
      await memberStream.close();
      await adminStream.close();
      await ownerStream.close();
    }
  });

  test("removal stops events and says only that you left; a resume replays by current membership", async () => {
    resetMessagePostLimit();
    const channel = await newChannel(owner, { kind: "private" });
    const start = lastEventId();
    const stream = await openStream(member, { after: start });
    try {
      // Being added brings the channel's summary, so the list gains it without a refetch.
      await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
      const added = await stream.waitFor((frame) => frame.event === "member.changed" && frame.data.channelId === channel.id);
      expect(added?.data).toMatchObject({ userId: member.userId, member: { role: "member" }, memberCount: 2, channel: { id: channel.id, name: channel.name, role: "member", unread: false } });
      await post(owner, channel.id, "Before removal");
      expect(await stream.waitFor((frame) => frame.event === "message.created" && frame.data.channelId === channel.id)).not.toBeNull();
      await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${member.userId}`);
      const removed = await stream.waitFor((frame) => frame.event === "member.changed" && frame.data.channelId === channel.id && frame.data.removed === true);
      expect(removed?.data).toEqual({ type: "member.changed", channelId: channel.id, userId: member.userId, removed: true });
      await post(owner, channel.id, "After removal: secret");
      await Bun.sleep(200);
      expect(JSON.stringify(stream.frames)).not.toContain("After removal");
    } finally {
      await stream.close();
    }
    // Resuming from before the removal replays nothing of the channel but the removal notice (T763).
    const resumed = await openStream(member, { lastEventId: start });
    try {
      await resumed.waitFor((frame) => frame.event === "member.changed" && frame.data.channelId === channel.id);
      await Bun.sleep(150);
      expect(JSON.stringify(resumed.frames)).not.toContain("Before removal");
      const replayed = resumed.frames.filter((frame) => frame.data.channelId === channel.id);
      expect(replayed.length).toBeGreaterThan(0);
      for (const frame of replayed) expect(frame.data).toEqual({ type: "member.changed", channelId: channel.id, userId: member.userId, removed: true });
    } finally {
      await resumed.close();
    }
  });

  test("an unknown or too-old cursor, or a gap over 1,000, gets reset", async () => {
    const future = await openStream(member, { lastEventId: lastEventId() + 1_000 });
    try {
      const reset = await future.waitFor((frame) => frame.event === "reset");
      expect(reset?.data.lastEventId).toBe(lastEventId());
    } finally {
      await future.close();
    }
    const channel = await newChannel(member);
    const start = lastEventId();
    const at = new Date().toISOString();
    const insert = db.query("INSERT INTO message_events (channel_id, type, actor_id, target_user_id, created_at) VALUES (?, 'member.changed', ?, ?, ?)");
    db.transaction(() => { for (let index = 0; index < 1_001; index += 1) insert.run(channel.id, member.userId, member.userId, at); })();
    const gap = await openStream(member, { after: start });
    try {
      expect(await gap.waitFor((frame) => frame.event === "reset")).not.toBeNull();
      expect(gap.frames.filter((frame) => frame.event === "member.changed").length).toBe(0);
    } finally {
      await gap.close();
    }
    // Swept rows: a cursor before the oldest kept event resets too.
    db.query("UPDATE message_events SET created_at = ? WHERE id <= ?").run(new Date(Date.now() - 8 * 86_400_000).toISOString(), start + 10);
    expect(sweepMessageEvents()).toBeGreaterThan(0);
    const old = await openStream(member, { after: 1 });
    try {
      expect(await old.waitFor((frame) => frame.event === "reset")).not.toBeNull();
    } finally {
      await old.close();
    }
  });

  test("over 8 streams a person gets 429 with Retry-After", async () => {
    const restore = setStreamCapsForTests({ perUser: 2 });
    const streams = [await openStream(viewer), await openStream(viewer)];
    try {
      const third = await openStream(viewer);
      expect(third.response.status).toBe(429);
      expect(third.response.headers.get("Retry-After")).toBe("5");
      expect(await third.response.json()).toMatchObject({ code: "TOO_MANY_STREAMS", retryAfter: 5 });
    } finally {
      for (const stream of streams) await stream.close();
      restore();
    }
    // Slots come back when streams close.
    await Bun.sleep(50);
    const again = await openStream(viewer);
    expect(again.response.status).toBe(200);
    await again.close();
  });
});

describe("MSG-B: the sidebar's unread counts and the ownership claim flag (D1536, D1543)", () => {
  const block = (userId: string) => db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), userId);
  const unblock = (userId: string) => db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(userId);

  test("GET /messages/unread gives the caller's own counts and nothing else", async () => {
    resetMessagePostLimit();
    const reader = await createUser("Msg unread reader");
    setRole(reader, "member");
    expect(await api(reader, "GET", "/messages/unread")).toMatchObject({ status: 200, body: { unreadChannels: 0, mentions: 0 } });
    const first = await newChannel(owner, { memberIds: [reader.userId, member.userId] });
    const second = await newChannel(owner, { kind: "private", memberIds: [reader.userId] });
    await newChannel(owner, { kind: "private" });
    await post(owner, first.id, "one");
    await post(owner, first.id, "two");
    await post(owner, second.id, "three");
    const counts = await api(reader, "GET", "/messages/unread");
    expect(counts.status).toBe(200);
    // Counts only: no ids, names or text of any channel.
    expect(Object.keys(counts.body).sort()).toEqual(["mentions", "unreadChannels"]);
    expect(counts.body).toEqual({ unreadChannels: 2, mentions: 0 });
    // Your own message in a third channel never makes it unread for you.
    const third = await newChannel(reader);
    await post(reader, third.id, "mine");
    expect((await api(reader, "GET", "/messages/unread")).body).toEqual({ unreadChannels: 2, mentions: 0 });
    // Reading one channel lowers only the reader's count.
    const page = await api(reader, "GET", `/messages/channels/${second.id}/messages`);
    await api(reader, "POST", `/messages/channels/${second.id}/read`, { seq: page.body.messages.at(-1).seq });
    expect((await api(reader, "GET", "/messages/unread")).body).toEqual({ unreadChannels: 1, mentions: 0 });
    expect((await api(member, "GET", "/messages/unread")).body.unreadChannels).toBeGreaterThanOrEqual(1);
    // Signed out: refused.
    expect((await api(null, "GET", "/messages/unread")).status).toBe(401);
  });

  test("you.canClaimOwnership is true only for the one eligible claimant while no live owner remains", async () => {
    resetMessagePostLimit();
    const early = await createUser("Msg claim early member");
    const manager = await createUser("Msg claim manager");
    setRole(early, "member");
    setRole(manager, "member");
    const channel = await newChannel(owner, { kind: "private", memberIds: [viewer.userId] });
    const path = `/messages/channels/${channel.id}/members`;
    await Bun.sleep(5);
    await api(owner, "POST", path, { userIds: [early.userId] });
    await Bun.sleep(5);
    await api(owner, "POST", path, { userIds: [manager.userId] });
    expect((await api(owner, "PATCH", `${path}/${manager.userId}`, { role: "manager" })).status).toBe(200);
    const flag = async (session: Session) => (await api(session, "GET", `/messages/channels/${channel.id}`)).body.channel?.you?.canClaimOwnership;
    // A live owner: nobody may claim.
    for (const session of [owner, viewer, early, manager]) expect(await flag(session)).toBe(false);
    block(owner.userId);
    try {
      // The manager is the claimant; the longer-standing member and the viewer are not; an admin outside sees nothing.
      expect(await flag(manager)).toBe(true);
      expect(await flag(early)).toBe(false);
      expect(await flag(viewer)).toBe(false);
      expect((await api(admin, "GET", `/messages/channels/${channel.id}`)).status).toBe(404);
      expect((await api(manager, "PATCH", `${path}/${manager.userId}`, { role: "owner" })).status).toBe(200);
      // Claimed: the flag is gone for everyone.
      for (const session of [viewer, early, manager]) expect(await flag(session)).toBe(false);
    } finally {
      unblock(owner.userId);
    }
  });
});
