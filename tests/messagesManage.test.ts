import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bareUser, newChannel, openDm, openStream, person, post, uniqueName, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests, mcpToolSpecs } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { NOOK_AGENT_TOOLS, NOOK_NEVER_TOOLS } = await import("../server/agents/nookBridge");
const { sweepBin } = await import("../server/bin");

/**
 * Messages MSG-C (docs/plan/MESSAGES.md §8.3–8.5): archive and the Bin (D1556, T782), conversions
 * (D1559, T783), pins (D1555), forward (D1554, T780), and each member's own level, mute and star
 * (D1557, D1558, T781).
 */

let owner: Session;
let manager: Session;
let member: Session;
let outsider: Session;
let viewer: Session;

const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json, structured: result.structuredContent as Json | undefined };
};
const messagesKey = (userId: string, permission: "read" | "write", ids: string[] | null = null) => createApiKey(userId, {
  name: "manage key", surfaces: "both", expiresInDays: 30,
  grants: ids ? ids.map((id) => ({ module: "messages" as const, permission, resourceKind: "channel" as const, resourceId: id })) : [{ module: "messages", permission, resourceKind: null, resourceId: null }]
});

async function team(kind: "public" | "private" = "public") {
  const channel = await newChannel(owner, { kind });
  await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [manager.userId, member.userId, viewer.userId] });
  await api(owner, "PATCH", `/messages/channels/${channel.id}/members/${manager.userId}`, { role: "manager" });
  return channel;
}

beforeAll(async () => {
  owner = await person("Mg Owner");
  manager = await person("Mg Manager");
  member = await person("Mg Member");
  outsider = await person("Mg Outsider");
  viewer = await person("Mg Viewer", "viewer");
});
beforeEach(() => { resetMessagePostLimit(); resetMcpLimits(); });

describe("T782 archive", () => {
  test("managers archive; every write route refuses with CHANNEL_ARCHIVED; reading, search, read marks, leaving and own settings still work", async () => {
    const channel = await team();
    const first = await post(member, channel.id, "before the archive");
    const mine = await post(owner, channel.id, "owner's line");
    expect((await api(member, "POST", `/messages/channels/${channel.id}/archive`)).body.code).toBe("NOT_MANAGER");
    const archived = await api(manager, "POST", `/messages/channels/${channel.id}/archive`);
    expect(archived.status).toBe(200);
    expect(archived.body.channel.archivedAt).not.toBeNull();
    expect(archived.body.channel.you).toMatchObject({ canPost: false, canPin: false, canAttach: false, canManage: false, canArchive: true });
    const writes: Array<[Session, string, string, Json?]> = [
      [member, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "late" }],
      [member, "PATCH", `/messages/messages/${first.message.id}`, { markdown: "edited" }],
      [member, "DELETE", `/messages/messages/${first.message.id}`],
      [member, "PUT", `/reactions/message/${first.message.id}/thumbs_up`],
      [member, "PUT", `/messages/messages/${first.message.id}/pin`],
      [member, "DELETE", `/messages/messages/${first.message.id}/pin`],
      [outsider, "POST", `/messages/channels/${channel.id}/join`],
      [owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [outsider.userId] }],
      [owner, "DELETE", `/messages/channels/${channel.id}/members/${member.userId}`],
      [owner, "PATCH", `/messages/channels/${channel.id}/members/${member.userId}`, { role: "manager" }],
      [owner, "PATCH", `/messages/channels/${channel.id}`, { topic: "new" }],
      [owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "private" }],
      [owner, "DELETE", `/messages/messages/${mine.message.id}`]
    ];
    for (const [session, method, path, body] of writes) {
      const result = await api(session, method, path, body);
      expect({ method, path, status: result.status, code: result.body.code }).toEqual({ method, path, status: 403, code: "CHANNEL_ARCHIVED" });
    }
    // Forwarding into it is refused per target; keys get the same refusal.
    const elsewhere = await team();
    const source = await post(member, elsewhere.id, "forward me");
    const forward = await api(member, "POST", `/messages/messages/${source.message.id}/forward`, { targets: [channel.id] });
    expect(forward.body).toMatchObject({ code: "FORWARD_REFUSED", targets: [{ target: channel.id, code: "CHANNEL_ARCHIVED" }] });
    const key = messagesKey(member.userId, "write");
    expect((await call("post_message", { channelId: channel.id, text: "via key" }, key.id)).body.reason).toBe("CHANNEL_ARCHIVED");
    // Still readable, searchable (by members and readers), linkable; own state moves.
    expect((await api(outsider, "GET", `/messages/channels/${channel.id}/messages`)).status).toBe(200);
    expect((await api(member, "POST", `/messages/channels/${channel.id}/read`, { seq: first.message.seq })).status).toBe(200);
    expect((await api(member, "PATCH", `/messages/channels/${channel.id}/membership`, { starred: true })).status).toBe(200);
    // Out of members' lists; in the archived browse list; unarchive brings it back.
    expect((await api(member, "GET", "/messages/bootstrap")).body.channels.map((item: Json) => item.id)).not.toContain(channel.id);
    expect((await api(outsider, "GET", "/messages/channels?archived=1")).body.channels.map((item: Json) => item.id)).toContain(channel.id);
    expect((await api(outsider, "GET", "/messages/channels")).body.channels.map((item: Json) => item.id)).not.toContain(channel.id);
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/leave`)).status).toBe(200);
    expect((await api(manager, "POST", `/messages/channels/${channel.id}/unarchive`)).body.channel.archivedAt).toBeNull();
    expect((await api(member, "GET", "/messages/bootstrap")).body.channels.map((item: Json) => item.id)).toContain(channel.id);
    const lines = (await api(member, "GET", `/messages/channels/${channel.id}/messages`)).body.messages.filter((item: Json) => item.kind === "system").map((item: Json) => item.system.type);
    expect(lines).toEqual(expect.arrayContaining(["archived", "unarchived"]));
  });

  test("an archived private channel is listed for its members only; DMs cannot be archived or deleted", async () => {
    const channel = await team("private");
    await api(owner, "POST", `/messages/channels/${channel.id}/archive`);
    expect((await api(member, "GET", "/messages/channels?archived=1")).body.channels.map((item: Json) => item.id)).toContain(channel.id);
    expect((await api(outsider, "GET", "/messages/channels?archived=1")).body.channels.map((item: Json) => item.id)).not.toContain(channel.id);
    const dm = await openDm(owner, [member]);
    expect((await api(owner, "POST", `/messages/channels/${dm.id}/archive`)).body.code).toBe("DM_CANNOT_ARCHIVE");
    expect((await api(owner, "DELETE", `/messages/channels/${dm.id}`)).body.code).toBe("DM_CANNOT_DELETE");
    expect((await api(outsider, "POST", `/messages/channels/${dm.id}/archive`)).status).toBe(404);
  });
});

describe("T782 the Bin", () => {
  test("owners delete; binned is 404 for everyone; the Bin lists it to owners only; restore; a taken name answers NAME_TAKEN", async () => {
    const channel = await team("private");
    await post(member, channel.id, "history");
    expect((await api(manager, "DELETE", `/messages/channels/${channel.id}`)).body.code).toBe("NOT_OWNER");
    const stream = await openStream(member);
    await stream.waitFor((frame) => frame.event === "open" || true, 50);
    const deleted = await api(owner, "DELETE", `/messages/channels/${channel.id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.purgeAfter).toBeString();
    const dropped = await stream.waitFor((frame) => frame.event === "member.changed" && frame.data.channelId === channel.id);
    expect(dropped?.data).toEqual({ type: "member.changed", channelId: channel.id, userId: member.userId, removed: true });
    await stream.close();
    for (const session of [owner, manager, member]) {
      expect((await api(session, "GET", `/messages/channels/${channel.id}`)).status).toBe(404);
      expect((await api(session, "GET", `/messages/channels/${channel.id}/messages`)).status).toBe(404);
      expect((await api(session, "GET", "/messages/bootstrap")).body.channels.map((item: Json) => item.id)).not.toContain(channel.id);
    }
    expect((await api(owner, "GET", `/messages/search?q=${encodeURIComponent(channel.name)}`)).status).toBe(200);
    expect(JSON.stringify((await api(owner, "GET", `/search?scope=channels&q=${channel.name}`)).body)).not.toContain(channel.id);
    const ownerBin = (await api(owner, "GET", "/bin")).body.items.filter((item: Json) => item.type === "channel");
    expect(ownerBin.map((item: Json) => item.id)).toContain(channel.id);
    expect(ownerBin.find((item: Json) => item.id === channel.id)).toMatchObject({ title: `#${channel.name}`, can_purge: true });
    for (const session of [manager, member, outsider]) expect(JSON.stringify((await api(session, "GET", "/bin")).body)).not.toContain(channel.id);
    expect((await api(member, "POST", `/bin/channel/${channel.id}/restore`)).status).toBe(404);
    // The name is free while binned; restoring then clashes.
    const reuse = await api(outsider, "POST", "/messages/channels", { name: channel.name });
    expect(reuse.status).toBe(201);
    const clash = await api(owner, "POST", `/bin/channel/${channel.id}/restore`);
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("NAME_TAKEN");
    await api(outsider, "PATCH", `/messages/channels/${reuse.body.channel.id}`, { name: uniqueName("renamed") });
    expect((await api(owner, "POST", `/bin/channel/${channel.id}/restore`)).status).toBe(200);
    expect((await api(member, "GET", `/messages/channels/${channel.id}/messages`)).status).toBe(200);
  });

  test("purging (now, or by retention) leaves nothing behind", async () => {
    const channel = await team();
    const root = await post(owner, channel.id, `purge me @[Mg Member](user:${member.userId}) https://example.test`);
    const reply = await post(member, channel.id, "a reply", { threadRootId: root.message.id });
    await api(member, "PUT", `/reactions/message/${root.message.id}/thumbs_up`);
    await api(member, "PUT", `/messages/messages/${root.message.id}/pin`);
    const file = await upload(owner, "purge.txt", "p", { attachTo: "message" });
    const withFile = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "file", fileIds: [file.id] });
    const key = createApiKey(owner.userId, { name: "named", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: "channel", resourceId: channel.id }] });
    expect(key.id).toBeString();
    const ids = [root.message.id, reply.message.id, withFile.body.message.id];
    const seqs = [root.message.seq, reply.message.seq, withFile.body.message.seq];
    expect((await api(owner, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    expect((await api(owner, "DELETE", `/bin/channel/${channel.id}`)).status).toBe(200);
    const left = (sql: string, ...values: Array<string | number>) => (db.query(sql).get(...values) as { n: number }).n;
    const inIds = `(SELECT value FROM json_each('${JSON.stringify(ids)}'))`;
    expect({
      channel: left("SELECT COUNT(*) AS n FROM channels WHERE id = ?", channel.id),
      members: left("SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ?", channel.id),
      messages: left("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", channel.id),
      events: left("SELECT COUNT(*) AS n FROM message_events WHERE channel_id = ?", channel.id),
      pins: left("SELECT COUNT(*) AS n FROM message_pins WHERE channel_id = ?", channel.id),
      mentions: left(`SELECT COUNT(*) AS n FROM message_mentions WHERE message_id IN ${inIds}`),
      follows: left(`SELECT COUNT(*) AS n FROM thread_follows WHERE root_id IN ${inIds}`),
      reactions: left(`SELECT COUNT(*) AS n FROM reactions WHERE target_kind = 'message' AND target_id IN ${inIds}`),
      links: left(`SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id IN ${inIds}`),
      files: left(`SELECT COUNT(*) AS n FROM message_files WHERE message_id IN ${inIds}`),
      fts: left(`SELECT COUNT(*) AS n FROM message_fts WHERE rowid IN (SELECT value FROM json_each('${JSON.stringify(seqs)}'))`),
      grants: left("SELECT COUNT(*) AS n FROM api_key_grants WHERE resource_kind = 'channel' AND resource_id = ?", channel.id),
      bells: left("SELECT COUNT(*) AS n FROM notifications WHERE module = 'messages' AND (dedupe_key = ? OR dedupe_key = ?)", `messages:c:${channel.id}`, `messages:t:${root.message.id}`)
    }).toEqual({ channel: 0, members: 0, messages: 0, events: 0, pins: 0, mentions: 0, follows: 0, reactions: 0, links: 0, files: 0, fts: 0, grants: 0, bells: 0 });
    // The uploader's document stays in their Files.
    expect(db.query("SELECT COUNT(*) AS n FROM documents WHERE id = ?").get(file.id)).toEqual({ n: 1 });

    const due = await team();
    await post(owner, due.id, "retention");
    await api(owner, "DELETE", `/messages/channels/${due.id}`);
    db.query("UPDATE channels SET purge_after = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), due.id);
    await sweepBin();
    expect(db.query("SELECT COUNT(*) AS n FROM channels WHERE id = ?").get(due.id)).toEqual({ n: 0 });
  });
});

describe("T783 conversions", () => {
  test("a group DM becomes a private channel in place: any member, a free name, converter owner, nobody hidden; the response warns about key reach", async () => {
    const third = await person("Mg Third");
    const group = await openDm(member, [owner, third]);
    await post(member, group.id, "group history");
    expect((await api(outsider, "POST", `/messages/channels/${group.id}/convert`, { to: "private", name: uniqueName("x") })).status).toBe(404);
    expect((await api(member, "POST", `/messages/channels/${group.id}/convert`, { to: "public", name: uniqueName("x") })).body.code).toBe("INVALID_CONVERSION");
    expect((await api(member, "POST", `/messages/channels/${group.id}/convert`, { to: "private", name: "Bad Name" })).body.code).toBe("INVALID_NAME");
    const taken = await newChannel(outsider);
    expect((await api(member, "POST", `/messages/channels/${group.id}/convert`, { to: "private", name: taken.name })).body.code).toBe("NAME_TAKEN");
    const name = uniqueName("grp");
    const converted = await api(member, "POST", `/messages/channels/${group.id}/convert`, { to: "private", name });
    expect(converted.status).toBe(200);
    expect(converted.body.keyReachWidened).toBe(true);
    expect(converted.body.channel).toMatchObject({ id: group.id, kind: "private", name, you: { role: "owner" } });
    expect((await api(third, "GET", `/messages/channels/${group.id}`)).body.channel.you.role).toBe("member");
    expect(db.query("SELECT dm_key FROM channels WHERE id = ?").get(group.id)).toEqual({ dm_key: null });
    expect(db.query("SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ? AND hidden = 1").get(group.id)).toEqual({ n: 0 });
    // Ids and kinds only in the audit.
    const audit = db.query("SELECT metadata_json AS details FROM audit_log WHERE event_type = 'messages.channel_converted' AND metadata_json LIKE ? ORDER BY created_at DESC LIMIT 1").get(`%${group.id}%`) as { details: string };
    expect(JSON.parse(audit.details)).toEqual({ channelId: group.id, from: "group_dm", to: "private" });
    // A 1:1 DM never converts.
    const one = await openDm(member, [owner]);
    expect((await api(member, "POST", `/messages/channels/${one.id}/convert`, { to: "private", name: uniqueName("no") })).body.code).toBe("DM_CANNOT_CONVERT");
  });

  test("public ↔ private: owners only; private → public needs the name typed; outside readers lose access at once", async () => {
    const channel = await team();
    const line = await post(member, channel.id, "readable by the team");
    expect((await api(outsider, "GET", `/messages/messages/${line.message.id}`)).status).toBe(200);
    expect((await api(manager, "POST", `/messages/channels/${channel.id}/convert`, { to: "private" })).body.code).toBe("NOT_OWNER");
    expect((await api(viewer, "POST", `/messages/channels/${channel.id}/convert`, { to: "private" })).status).toBe(403);
    const closed = await api(owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "private" });
    expect(closed.body).toMatchObject({ channel: { kind: "private" }, keyReachWidened: false });
    expect((await api(outsider, "GET", `/messages/messages/${line.message.id}`)).status).toBe(404);
    expect((await api(outsider, "GET", `/messages/search?q=readable`)).body.hits.map((hit: Json) => hit.message.id)).not.toContain(line.message.id);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "public" })).body.code).toBe("CONFIRM_NAME_MISMATCH");
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "public", confirmName: "wrong" })).body.code).toBe("CONFIRM_NAME_MISMATCH");
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "public", confirmName: channel.name })).body.channel.kind).toBe("public");
    expect((await api(outsider, "GET", `/messages/messages/${line.message.id}`)).status).toBe(200);
    const lines = (await api(owner, "GET", `/messages/channels/${channel.id}/messages`)).body.messages.filter((item: Json) => item.system?.type === "converted").map((item: Json) => [item.system.from, item.system.to]);
    expect(lines).toEqual([["public", "private"], ["private", "public"]]);
  });
});

describe("pins (D1555)", () => {
  test("members pin and unpin; a system line once; the list is newest first; system lines, tombstones and outsiders are refused; 100 at most", async () => {
    const channel = await team();
    const a = await post(member, channel.id, "pin a");
    const b = await post(member, channel.id, "pin b");
    const pinned = await api(viewer, "PUT", `/messages/messages/${a.message.id}/pin`);
    expect(pinned.status).toBe(200);
    expect(pinned.body.message.pinned).toMatchObject({ by: { id: viewer.userId } });
    expect((await api(viewer, "PUT", `/messages/messages/${a.message.id}/pin`)).status).toBe(200);
    await api(member, "PUT", `/messages/messages/${b.message.id}/pin`);
    const pins = await api(outsider, "GET", `/messages/channels/${channel.id}/pins`);
    expect(pins.body.pins.map((pin: Json) => pin.message.id)).toEqual([b.message.id, a.message.id]);
    expect((await api(outsider, "PUT", `/messages/messages/${a.message.id}/pin`)).body.code).toBe("NOT_A_MEMBER");
    const timeline = (await api(member, "GET", `/messages/channels/${channel.id}/messages`)).body.messages as Json[];
    expect(timeline.filter((item) => item.system?.type === "pinned").map((item) => item.system.messageId)).toEqual([a.message.id, b.message.id]);
    const system = timeline.find((item) => item.kind === "system")!;
    expect((await api(owner, "PUT", `/messages/messages/${system.id}/pin`)).body.code).toBe("PIN_NOT_ALLOWED");
    expect((await api(member, "DELETE", `/messages/messages/${a.message.id}/pin`)).body.message.pinned).toBeNull();
    expect((await api(member, "GET", `/messages/channels/${channel.id}/pins`)).body.pins).toHaveLength(1);
    // The cap: 100 pins per conversation.
    const at = new Date().toISOString();
    for (let n = 0; n < 99; n += 1) {
      const id = crypto.randomUUID();
      const seq = (db.query("UPDATE message_seq SET value = value + 1 WHERE id = 1 RETURNING value").get() as { value: number }).value;
      db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, 'user', ?, 'x', 'x', ?)").run(id, seq, channel.id, member.userId, at);
      db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(channel.id, id, member.userId, at);
    }
    const over = await api(member, "PUT", `/messages/messages/${a.message.id}/pin`);
    expect(over.status).toBe(409);
    expect(over.body.code).toBe("PIN_LIMIT");
  });

  test("MCP: list_pins (read), pin_message and unpin_message (write); classified for chat agents", async () => {
    for (const name of ["list_pins", "pin_message", "unpin_message"]) {
      const spec = mcpToolSpecs.find((entry) => entry.name === name)!;
      expect(spec.outputSchema).toBeDefined();
      expect(spec.scopes).toEqual([name === "list_pins" ? "messages:read" : "messages:write"]);
    }
    expect(NOOK_AGENT_TOOLS.has("list_pins")).toBe(true);
    expect(NOOK_NEVER_TOOLS.has("pin_message") && NOOK_NEVER_TOOLS.has("unpin_message")).toBe(true);
    const channel = await team();
    const line = await post(member, channel.id, "pin via key");
    const read = messagesKey(member.userId, "read");
    expect((await call("pin_message", { messageId: line.message.id }, read.id)).body.code).toBe("SCOPE_REQUIRED");
    const write = messagesKey(member.userId, "write");
    const pinned = await call("pin_message", { messageId: line.message.id }, write.id);
    expect(pinned.structured?.message.pinned).toMatchObject({ by: expect.any(String) });
    expect((await call("list_pins", { channelId: channel.id }, read.id)).structured?.pins.map((pin: Json) => pin.message.id)).toEqual([line.message.id]);
    expect((await call("unpin_message", { messageId: line.message.id }, write.id)).structured?.message.pinned).toBeNull();
    const outsiderKey = messagesKey(outsider.userId, "write");
    expect((await call("pin_message", { messageId: line.message.id }, outsiderKey.id)).body.code).toBe("NOT_FOUND");
  });
});

describe("T780 forward", () => {
  test("a private source: no name, a link only for readers, files not uploaded by the forwarder stay behind; the snapshot never changes", async () => {
    const secret = await team("private");
    const open = await team();
    const ownFile = await upload(member, "mine.txt", "mine", { attachTo: "message" });
    const theirFile = await upload(owner, "theirs.txt", "theirs", { attachTo: "message" });
    const source = await api(member, "POST", `/messages/channels/${secret.id}/messages`, { markdown: `secret plan @[Mg Outsider](user:${outsider.userId})`, fileIds: [ownFile.id] });
    // The owner's file on another message, forwarded by the member: not shared.
    const otherSource = await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "owner's file", fileIds: [theirFile.id] });
    await api(open.id ? owner : owner, "POST", `/messages/channels/${open.id}/members`, { userIds: [outsider.userId] });
    const forwarded = await api(member, "POST", `/messages/messages/${source.body.message.id}/forward`, { targets: [open.id], comment: "fyi" });
    expect(forwarded.status).toBe(201);
    const copy = forwarded.body.messages[0] as Json;
    expect(copy).toMatchObject({ channelId: open.id, author: { id: member.userId }, markdown: "fyi" });
    expect(copy.forward).toMatchObject({ author: { name: expect.stringContaining("Mg Member"), kind: "person" }, markdown: source.body.message.markdown, source: { kind: "private" } });
    expect(copy.forward.source.name).toBeUndefined();
    expect(copy.files.map((file: Json) => file.id)).toEqual([ownFile.id]);
    // The outsider (a reader of the target, not of the source): no link, no source id; members of the source get both.
    const asOutsider = (await api(outsider, "GET", `/messages/messages/${copy.id}`)).body.message.forward;
    expect(asOutsider.source).toEqual({ kind: "private" });
    expect(asOutsider.sourceMessageId).toBeUndefined();
    const asMember = (await api(member, "GET", `/messages/messages/${copy.id}`)).body.message.forward;
    expect(asMember.source.href).toContain(source.body.message.id);
    // Mentions inside the snapshot notify nobody.
    expect(db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(copy.id)).toEqual({ n: 0 });
    // The file travelled as a new link on the copy: the outsider reads it there.
    expect((await api(outsider, "GET", `/files/${ownFile.id}`)).status).toBe(200);
    const other = await api(member, "POST", `/messages/messages/${otherSource.body.message.id}/forward`, { targets: [open.id] });
    expect(other.body.messages[0].files).toEqual([]);
    expect(other.body.messages[0].forward.files).toEqual([{ name: "theirs.txt", notShared: true }]);
    expect((await api(outsider, "GET", `/files/${theirFile.id}`)).status).toBe(404);
    // Edits and deletes of the source change nothing in the copy (but the link goes for everyone).
    await api(member, "PATCH", `/messages/messages/${source.body.message.id}`, { markdown: "changed" });
    await api(member, "DELETE", `/messages/messages/${source.body.message.id}`);
    const after = (await api(member, "GET", `/messages/messages/${copy.id}`)).body.message.forward;
    expect(after.markdown).toBe(source.body.message.markdown);
    expect(after.source.href).toBeUndefined();
  });

  test("a public source keeps its name; forwards of forwards flatten; system lines and tombstones are refused; every target or none", async () => {
    const open = await team();
    const other = await team();
    const source = await post(member, open.id, "public words");
    const first = (await api(member, "POST", `/messages/messages/${source.message.id}/forward`, { targets: [other.id] })).body.messages[0] as Json;
    expect(first.forward.source).toMatchObject({ kind: "public", name: open.name });
    const second = await api(owner, "POST", `/messages/messages/${first.id}/forward`, { targets: [open.id] });
    expect(second.body.messages[0].forward).toMatchObject({ markdown: "public words", source: { kind: "public", name: open.name } });
    const system = (await api(member, "GET", `/messages/channels/${open.id}/messages`)).body.messages.find((item: Json) => item.kind === "system");
    expect((await api(member, "POST", `/messages/messages/${system.id}/forward`, { targets: [other.id] })).body.code).toBe("FORWARD_NOT_ALLOWED");
    const secret = await newChannel(outsider, { kind: "private" });
    const before = (db.query("SELECT COUNT(*) AS n FROM messages WHERE forward_json IS NOT NULL").get() as { n: number }).n;
    const refused = await api(member, "POST", `/messages/messages/${source.message.id}/forward`, { targets: [other.id, secret.id] });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: "FORWARD_REFUSED", targets: [{ target: secret.id, code: "NOT_FOUND" }] });
    expect((db.query("SELECT COUNT(*) AS n FROM messages WHERE forward_json IS NOT NULL").get() as { n: number }).n).toBe(before);
    expect((await api(member, "POST", `/messages/messages/${source.message.id}/forward`, { targets: [] })).status).toBe(400);
    expect((await api(member, "POST", `/messages/messages/${source.message.id}/forward`, { targets: Array.from({ length: 6 }, () => other.id + "x") })).status).toBe(400);
    // A deleted message's forward snapshot is wiped with it (T769).
    await api(member, "DELETE", `/messages/messages/${first.id}`);
    expect(db.query("SELECT COUNT(*) AS n FROM messages WHERE id = ?").get(first.id)).toEqual({ n: 0 });
  });
});

describe("T781 own settings: level, mute, star", () => {
  test("PATCH membership changes only the caller's row; summaries and views carry it; nobody else's state is ever sent", async () => {
    const channel = await team();
    const patched = await api(viewer, "PATCH", `/messages/channels/${channel.id}/membership`, { notify: "all", muted: true, starred: true });
    expect(patched.status).toBe(200);
    expect(patched.body).toEqual({ notify: "all", notifyIsDefault: false, muted: true, starred: true });
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.you).toMatchObject({ notify: "mentions", notifyIsDefault: true, muted: false, starred: false });
    const summary = (await api(viewer, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === channel.id);
    expect(summary).toMatchObject({ notify: "all", muted: true, starred: true, archivedAt: null });
    expect((await api(viewer, "PATCH", `/messages/channels/${channel.id}/membership`, { notify: "default" })).body.notifyIsDefault).toBe(true);
    expect((await api(outsider, "PATCH", `/messages/channels/${channel.id}/membership`, { starred: true })).body.code).toBe("NOT_A_MEMBER");
    expect((await api(viewer, "PATCH", `/messages/channels/${channel.id}/membership`, { notify: "loud" })).status).toBe(400);
    for (const path of [`/messages/channels/${channel.id}/members`, `/messages/channels/${channel.id}`]) {
      const text = JSON.stringify((await api(member, "GET", path)).body);
      expect(text).not.toContain("\"starred\":true");
      expect(text).not.toContain("\"muted\":true");
    }
    const dm = await openDm(member, [owner]);
    expect((await api(member, "GET", `/messages/channels/${dm.id}`)).body.channel.you).toMatchObject({ notify: "all", notifyIsDefault: true });
  });

  test("a just-opened empty DM keeps its place: activitySeq is when it was opened", async () => {
    const lonely = bareUser("Mg Lonely");
    const opened = await openDm(member, [{ userId: lonely.userId } as Session]);
    const summary = (await api(member, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === opened.id);
    expect(summary.lastSeq).toBe(0);
    expect(summary.activitySeq).toBeGreaterThan(0);
  });
});
