import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, request, type Session } from "./support/harness";
import { api, newChannel, openStream, person, post, uniqueName, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";
import { HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { readableDocument } = await import("../server/documentAccess");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { sweepBin } = await import("../server/bin");
const { CHANNEL_PURGE_BATCH } = await import("../server/messages/bin");

/**
 * Messages MSG-C, the security review's findings (docs/plan/MESSAGES.md §8): a file's readers never
 * depend on how many messages link it (1), a large forward is a 400 and never a 500 (2), the forwarder's
 * Files items need the D396 confirm (3), an owner withdrawing a file through the attachments route is
 * seen by the conversation and leaves no dead Undo (4), a restore whose name was taken is NAME_TAKEN
 * even in a race (5), and a large channel purges in bounded batches and resumes after a crash (6).
 */

let owner: Session;
let reader: Session;

beforeAll(async () => {
  owner = await person("Rc Owner");
  reader = await person("Rc Reader");
});
beforeEach(() => { resetMessagePostLimit(); resetMcpLimits(); });

const contentStatus = async (session: Session, documentId: string) => {
  const response = await request(`/files/${documentId}/content`, {}, session);
  await response.arrayBuffer();
  return response.status;
};
const count = (sql: string, ...values: Array<string | number>) => (db.query(sql).get(...values) as { n: number }).n;

/** Posts `documentId` in `n` private channels only its owner is in (links its reader cannot read). */
async function linkElsewhere(documentId: string, n: number) {
  for (let i = 0; i < n; i++) {
    resetMessagePostLimit();
    const channel = await newChannel(owner, { kind: "private" });
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "f", fileIds: [documentId] })).status).toBe(201);
  }
}

async function sharedPost(documentId: string) {
  const shared = await newChannel(owner, { kind: "private" });
  await api(owner, "POST", `/messages/channels/${shared.id}/members`, { userIds: [reader.userId] });
  resetMessagePostLimit();
  const posted = await api(owner, "POST", `/messages/channels/${shared.id}/messages`, { markdown: "f", fileIds: [documentId] });
  expect(posted.status).toBe(201);
  return { channel: shared, messageId: posted.body.message.id as string };
}

describe("finding 1: a file's readers do not depend on how many messages link it", () => {
  test("the reader's conversation is the 21st link (last): readable; removed, disabled, deleted message and binned channel end it", async () => {
    const doc = await upload(owner, "many-last.txt", "hello", { attachTo: "message" });
    await linkElsewhere(doc.id, 20);
    const { channel, messageId } = await sharedPost(doc.id);
    expect(count("SELECT COUNT(*) AS n FROM attachment_links WHERE document_id = ?", doc.id)).toBe(21);
    expect(await contentStatus(reader, doc.id)).toBe(200);
    // Removed from the conversation, then back.
    await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${reader.userId}`);
    expect(await contentStatus(reader, doc.id)).toBe(404);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [reader.userId] });
    expect(await contentStatus(reader, doc.id)).toBe(200);
    // A disabled (blocked) account reads nothing through it.
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), reader.userId);
    expect(readableDocument(doc.id, reader.userId)).toBeNull();
    db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(reader.userId);
    expect(readableDocument(doc.id, reader.userId)).not.toBeNull();
    // The channel in the Bin, then restored.
    expect((await api(owner, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    expect(await contentStatus(reader, doc.id)).toBe(404);
    expect((await api(owner, "POST", `/bin/channel/${channel.id}/restore`)).status).toBe(200);
    expect(await contentStatus(reader, doc.id)).toBe(200);
    // Its message deleted: the 20 other links grant the reader nothing.
    expect((await api(owner, "DELETE", `/messages/messages/${messageId}`)).status).toBe(200);
    expect(await contentStatus(reader, doc.id)).toBe(404);
    expect(await contentStatus(owner, doc.id)).toBe(200);
  }, HEAVY_TEST_TIMEOUT_MS);

  test("the reader's conversation is the first link, followed by 20 more: readable", async () => {
    const doc = await upload(owner, "many-first.txt", "hello", { attachTo: "message" });
    const { channel } = await sharedPost(doc.id);
    await linkElsewhere(doc.id, 20);
    expect(count("SELECT COUNT(*) AS n FROM attachment_links WHERE document_id = ?", doc.id)).toBe(21);
    expect(await contentStatus(reader, doc.id)).toBe(200);
    expect((await request(`/files/${doc.id}`, {}, reader)).status).toBe(200);
    // Never in the reader's lists (the host branch is for single reads only).
    expect(JSON.stringify((await api(reader, "GET", "/files")).body)).not.toContain(doc.id);
    await api(owner, "DELETE", `/messages/channels/${channel.id}/members/${reader.userId}`);
    expect(await contentStatus(reader, doc.id)).toBe(404);
  }, HEAVY_TEST_TIMEOUT_MS);
});

describe("finding 2: forwarding a large message", () => {
  test("a large multi-byte message forwards (the snapshot keeps no copy of its text; the text is derived when read)", async () => {
    const source = await newChannel(owner);
    const target = await newChannel(owner);
    const key = createApiKey(owner.userId, { name: "k", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const result = await invokeMcpToolForTests("post_message", { channelId: source.id, text: "漢".repeat(40_000), blocks: [{ type: "code", text: "字".repeat(20_000) }] }, key.id) as Json;
    expect(result.isError).toBeFalsy();
    const posted = JSON.parse(result.content[0].text).message as Json;
    const forwarded = await api(owner, "POST", `/messages/messages/${posted.id}/forward`, { targets: [target.id] });
    expect(forwarded.status).toBe(201);
    const copy = forwarded.body.messages[0] as Json;
    const stored = JSON.parse((db.query("SELECT forward_json FROM messages WHERE id = ?").get(copy.id) as { forward_json: string }).forward_json);
    expect(stored.text).toBeUndefined();
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(262_144);
    // The view's text is the source's plain text, as before.
    const source2 = (await api(owner, "GET", `/messages/messages/${posted.id}`)).body.message as Json;
    expect(copy.forward.text).toBe(source2.text);
    expect(copy.forward.text).toContain("字字字");
  }, HEAVY_TEST_TIMEOUT_MS);

  test("a snapshot past 256 KiB is FORWARD_TOO_LARGE (400) and nothing is posted to any target", async () => {
    const source = await newChannel(owner);
    const targets = [await newChannel(owner), await newChannel(owner)];
    const big = await post(owner, source.id, "to be enlarged");
    // As stored by any path: 40,000 control characters (6 bytes each once in JSON) and 64 KiB of blocks.
    const blocks = JSON.stringify([{ type: "code", text: "字".repeat(21_000) }]);
    db.query("UPDATE messages SET body_md = ?, blocks_json = ? WHERE id = ?").run("\u0001".repeat(40_000), blocks, big.message.id);
    const before = targets.map((target) => count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", target.id));
    const refused = await api(owner, "POST", `/messages/messages/${big.message.id}/forward`, { targets: targets.map((target) => target.id) });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("FORWARD_TOO_LARGE");
    expect(targets.map((target) => count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", target.id))).toEqual(before);
  });
});

describe("finding 3: forwarding the forwarder's own Files items", () => {
  test("needs confirmFiles (409 CONFIRM_REQUIRED naming each file, nothing posted); confirmed, the file travels and the audit keeps fromFiles", async () => {
    const source = await newChannel(owner);
    const target = await newChannel(owner);
    const item = await upload(owner, `report-${uniqueName("f")}.txt`, "the report");
    const upload1 = await upload(owner, "upload.txt", "u", { attachTo: "message" });
    const posted = await api(owner, "POST", `/messages/channels/${source.id}/messages`, { markdown: "both", fileIds: [item.id, upload1.id], confirmFiles: true });
    expect(posted.status).toBe(201);
    const before = count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", target.id);
    const refused = await api(owner, "POST", `/messages/messages/${posted.body.message.id}/forward`, { targets: [target.id] });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("CONFIRM_REQUIRED");
    expect(refused.body.files).toEqual([{ id: item.id, name: expect.stringContaining("report-") }]);
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", target.id)).toBe(before);
    const confirmed = await api(owner, "POST", `/messages/messages/${posted.body.message.id}/forward`, { targets: [target.id], confirmFiles: true });
    expect(confirmed.status).toBe(201);
    const copy = confirmed.body.messages[0] as Json;
    expect(copy.files.map((file: Json) => file.id).sort()).toEqual([item.id, upload1.id].sort());
    const audits = (db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'attachment.link' AND metadata_json LIKE ?").all(`%${copy.id}%`) as Array<{ metadata_json: string }>)
      .map((row) => JSON.parse(row.metadata_json) as Json);
    expect(audits.find((row) => row.documentId === item.id)?.fromFiles).toBe(true);
    expect(audits.find((row) => row.documentId === upload1.id)?.fromFiles).toBeUndefined();
    // Only Attachments-folder uploads: no confirm needed.
    const plain = await api(owner, "POST", `/messages/channels/${source.id}/messages`, { markdown: "upload only", fileIds: [(await upload(owner, "u2.txt", "u", { attachTo: "message" })).id] });
    expect((await api(owner, "POST", `/messages/messages/${plain.body.message.id}/forward`, { targets: [target.id] })).status).toBe(201);
    // Someone else forwarding: the owner's Files item does not travel, so nothing to confirm.
    await api(owner, "POST", `/messages/channels/${target.id}/members`, { userIds: [reader.userId] });
    await api(owner, "POST", `/messages/channels/${source.id}/members`, { userIds: [reader.userId] });
    const byReader = await api(reader, "POST", `/messages/messages/${posted.body.message.id}/forward`, { targets: [target.id] });
    expect(byReader.status).toBe(201);
    expect(byReader.body.messages[0].files).toEqual([]);
  });
});

describe("finding 4: the owner withdraws a file through the attachments route", () => {
  test("members hear message.updated; no Undo record is left; relink stays HOST_MANAGED", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [reader.userId] });
    const first = await upload(owner, "a.txt", "a", { attachTo: "message" });
    const second = await upload(owner, "b.txt", "b", { attachTo: "message" });
    const posted = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "two files", fileIds: [first.id, second.id] });
    const messageId = posted.body.message.id as string;
    const stream = await openStream(reader);
    await stream.waitFor(() => false, 50);
    expect((await api(owner, "DELETE", `/attachments/message/${messageId}/${first.id}`)).status).toBe(200);
    const updated = await stream.waitFor((frame) => frame.event === "message.updated" && frame.data.messageId === messageId);
    expect(updated?.data.message.files.map((file: Json) => file.id)).toEqual([second.id]);
    await stream.close();
    expect(count("SELECT COUNT(*) AS n FROM attachment_undo_records WHERE host_kind = 'message' AND host_id = ?", messageId)).toBe(0);
    const relink = await api(owner, "POST", "/attachments/relink", { hostKind: "message", hostId: messageId, documentId: first.id });
    expect(relink.status).toBe(409);
    expect(relink.body.code).toBe("HOST_MANAGED");
    // Text with files: the message stays.
    expect((await api(owner, "DELETE", `/attachments/message/${messageId}/${second.id}`)).status).toBe(200);
    expect((await api(reader, "GET", `/messages/messages/${messageId}`)).body.message).toMatchObject({ markdown: "two files", files: [] });
  });

  test("a files-only message left empty is deleted: removed without replies, a tombstone with them", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [reader.userId] });
    const lone = await upload(owner, "lone.txt", "l", { attachTo: "message" });
    const alone = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "", fileIds: [lone.id] });
    const aloneId = alone.body.message.id as string;
    const stream = await openStream(reader);
    await stream.waitFor(() => false, 50);
    expect((await api(owner, "DELETE", `/attachments/message/${aloneId}/${lone.id}`)).status).toBe(200);
    expect(await stream.waitFor((frame) => frame.event === "message.deleted" && frame.data.messageId === aloneId)).not.toBeNull();
    await stream.close();
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE id = ?", aloneId)).toBe(0);

    const threaded = await upload(owner, "threaded.txt", "t", { attachTo: "message" });
    const root = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "", fileIds: [threaded.id] });
    const rootId = root.body.message.id as string;
    const reply = await post(reader, channel.id, "a reply", { threadRootId: rootId });
    expect((await api(owner, "DELETE", `/attachments/message/${rootId}/${threaded.id}`)).status).toBe(200);
    expect(db.query("SELECT deleted_at IS NOT NULL AS gone, body_md FROM messages WHERE id = ?").get(rootId)).toEqual({ gone: 1, body_md: "" });
    expect((await api(reader, "GET", `/messages/messages/${reply.message.id}`)).status).toBe(200);
    // Its Attachments-folder file, linked nowhere now, goes to its owner's Bin as on every host (D395).
    expect((db.query("SELECT deleted_at FROM documents WHERE id = ?").get(threaded.id) as { deleted_at: string | null }).deleted_at).not.toBeNull();
  });
});

describe("finding 5: restoring a channel whose name was taken meanwhile", () => {
  test("a clash inside the write (a forced race) is NAME_TAKEN, and the channel stays in the Bin", async () => {
    const binned = await newChannel(owner);
    const other = await newChannel(reader);
    expect((await api(owner, "DELETE", `/messages/channels/${binned.id}`)).status).toBe(200);
    // Another writer takes the name between the check and the write: a trigger renames the other channel first.
    db.exec(`CREATE TEMP TRIGGER review_c_force_clash BEFORE UPDATE OF deleted_at ON channels
      WHEN OLD.id = '${binned.id}' AND NEW.deleted_at IS NULL
      BEGIN UPDATE channels SET name = '${binned.name}' WHERE id = '${other.id}'; END`);
    try {
      const clash = await api(owner, "POST", `/bin/channel/${binned.id}/restore`);
      expect(clash.status).toBe(409);
      expect(clash.body.code).toBe("NAME_TAKEN");
    } finally {
      db.exec("DROP TRIGGER IF EXISTS temp.review_c_force_clash");
    }
    expect(db.query("SELECT deleted_at IS NOT NULL AS binned FROM channels WHERE id = ?").get(binned.id)).toEqual({ binned: 1 });
    expect((db.query("SELECT name FROM channels WHERE id = ?").get(other.id) as { name: string }).name).toBe(other.name);
    expect((await api(owner, "POST", `/bin/channel/${binned.id}/restore`)).status).toBe(200);
  });
});

describe("finding 6: purging a large channel in batches", () => {
  const nextSeq = db.query("UPDATE message_seq SET value = value + 1 RETURNING value");

  /** A channel with `n` messages (every tenth a reply), with reactions, mentions, follows, pins, files, index rows, events and bells. */
  async function largeChannel(n: number) {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [reader.userId] });
    const file = await upload(owner, "big.txt", "b", { attachTo: "message" });
    // The system line for the member added.
    const existing = count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", channel.id);
    const ids: string[] = [];
    const seqs: number[] = [];
    const at = new Date().toISOString();
    db.transaction(() => {
      let root: string | null = null;
      for (let i = 0; i < n; i++) {
        const id = crypto.randomUUID();
        const seq = (nextSeq.get() as { value: number }).value;
        const reply: boolean = i % 10 !== 0 && root !== null;
        db.query("INSERT INTO messages (id, seq, channel_id, thread_root_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)")
          .run(id, seq, channel.id, reply ? root : null, owner.userId, `line ${i}`, `line ${i}`, at);
        db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)").run(seq, `line ${i}`);
        db.query("INSERT INTO message_events (channel_id, type, message_id, actor_id, created_at) VALUES (?, 'message.created', ?, ?, ?)").run(channel.id, id, owner.userId, at);
        if (!reply) root = id;
        if (i % 7 === 0) db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, 'thumbs_up', ?)").run(id, reader.userId, at);
        if (i % 11 === 0) db.query("INSERT INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, 'user')").run(id, reader.userId);
        if (i % 10 === 0) db.query("INSERT INTO thread_follows (root_id, user_id, following, last_read_seq) VALUES (?, ?, 1, 0)").run(id, reader.userId);
        ids.push(id);
        seqs.push(seq);
      }
      db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(channel.id, ids[0]!, owner.userId, at);
      db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, part_id, position, linked_by, created_at) VALUES ('message', ?, ?, NULL, 0, ?, ?)").run(ids[1]!, file.id, owner.userId, at);
      db.query("INSERT INTO message_files (message_id, document_id, position) VALUES (?, ?, 0)").run(ids[1]!, file.id);
    })();
    expect(count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", channel.id)).toBe(existing + n);
    return { channel, ids, seqs, fileId: file.id };
  }

  function leftovers(channelId: string, ids: readonly string[], seqs: readonly number[]) {
    const inIds = `(SELECT value FROM json_each('${JSON.stringify(ids)}'))`;
    return {
      channel: count("SELECT COUNT(*) AS n FROM channels WHERE id = ?", channelId),
      members: count("SELECT COUNT(*) AS n FROM channel_members WHERE channel_id = ?", channelId),
      messages: count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", channelId),
      events: count("SELECT COUNT(*) AS n FROM message_events WHERE channel_id = ?", channelId),
      pins: count("SELECT COUNT(*) AS n FROM message_pins WHERE channel_id = ?", channelId),
      mentions: count(`SELECT COUNT(*) AS n FROM message_mentions WHERE message_id IN ${inIds}`),
      follows: count(`SELECT COUNT(*) AS n FROM thread_follows WHERE root_id IN ${inIds}`),
      reactions: count(`SELECT COUNT(*) AS n FROM reactions WHERE target_kind = 'message' AND target_id IN ${inIds}`),
      links: count(`SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id IN ${inIds}`),
      files: count(`SELECT COUNT(*) AS n FROM message_files WHERE message_id IN ${inIds}`),
      fts: count(`SELECT COUNT(*) AS n FROM message_fts WHERE rowid IN (SELECT value FROM json_each('${JSON.stringify(seqs)}'))`),
      grants: count("SELECT COUNT(*) AS n FROM api_key_grants WHERE resource_kind = 'channel' AND resource_id = ?", channelId),
      bells: count("SELECT COUNT(*) AS n FROM notifications WHERE module = 'messages' AND dedupe_key = ?", `messages:c:${channelId}`)
    };
  }
  const NOTHING = { channel: 0, members: 0, messages: 0, events: 0, pins: 0, mentions: 0, follows: 0, reactions: 0, links: 0, files: 0, fts: 0, grants: 0, bells: 0 };

  test("5,000 messages purge now in more than one bounded transaction, within a CPU budget per batch, leaving nothing", async () => {
    const { channel, ids, seqs } = await largeChannel(5_000);
    createApiKey(owner.userId, { name: "named", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: "channel", resourceId: channel.id }] });
    const ftsBefore = count(`SELECT COUNT(*) AS n FROM message_fts WHERE rowid IN (SELECT seq FROM messages WHERE channel_id = ?)`, channel.id);
    expect(ftsBefore).toBe(5_000);
    expect((await api(owner, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    // Sample between turns of the event loop: each sample sees the work done since the last one.
    const samples: Array<{ messages: number; cpu: number }> = [];
    let sampling = true;
    const sample = () => {
      const usage = process.cpuUsage();
      samples.push({ messages: count("SELECT COUNT(*) AS n FROM messages WHERE channel_id = ?", channel.id), cpu: (usage.user + usage.system) / 1000 });
      if (sampling) setImmediate(sample);
    };
    sample();
    const purged = await api(owner, "DELETE", `/bin/channel/${channel.id}`);
    sampling = false;
    expect(purged.status).toBe(200);
    const seen = [...new Set(samples.map((item) => item.messages))];
    // More than one transaction: the sampler saw the channel part-way through.
    expect(seen.filter((value) => value > 0 && value < 5_000).length).toBeGreaterThanOrEqual(2);
    // No batch removed more than the batch size between two samples.
    for (let i = 1; i < samples.length; i++) expect(samples[i - 1]!.messages - samples[i]!.messages).toBeLessThanOrEqual(CHANNEL_PURGE_BATCH);
    // Each turn while messages were going did bounded work (CPU time, not wall time: tests/support/cpuTime.ts).
    const turns = samples.slice(1).map((item, index) => ({ removed: samples[index]!.messages - item.messages, cpu: item.cpu - samples[index]!.cpu })).filter((turn) => turn.removed > 0);
    expect(turns.length).toBeGreaterThanOrEqual(2);
    // About 20 ms of CPU per batch of 500 unloaded; the whole channel in one go was ten times that.
    expect(Math.max(...turns.map((turn) => turn.cpu))).toBeLessThan(250);
    expect(leftovers(channel.id, ids, seqs)).toEqual(NOTHING);
  }, HEAVY_TEST_TIMEOUT_MS * 2);

  test("an interrupted purge (marked, part of its messages gone) is finished by the sweep's resumed pass; restore answers purging meanwhile", async () => {
    const { channel, ids, seqs, fileId } = await largeChannel(1_200);
    expect((await api(owner, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    // What a crash after the first batch leaves: the mark, and the newest batch gone.
    db.query("UPDATE channels SET purge_started_at = ? WHERE id = ?").run(new Date().toISOString(), channel.id);
    db.query("DELETE FROM messages WHERE id IN (SELECT id FROM messages WHERE channel_id = ? ORDER BY seq DESC LIMIT ?)").run(channel.id, CHANNEL_PURGE_BATCH);
    expect((await api(owner, "POST", `/bin/channel/${channel.id}/restore`)).status).toBe(409);
    await sweepBin();
    expect(leftovers(channel.id, ids, seqs)).toEqual(NOTHING);
    // The uploader's document stays in their Files.
    expect(count("SELECT COUNT(*) AS n FROM documents WHERE id = ?", fileId)).toBe(1);
  }, HEAVY_TEST_TIMEOUT_MS);
});
