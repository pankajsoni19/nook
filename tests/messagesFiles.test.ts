import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, request, type Session } from "./support/harness";
import { api, bareUser, newChannel, openDm, person, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";
import { GIF_1X1, makePng } from "./support/images";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { readableDocument, readableDocumentPredicate, readableSinglePredicate, recentListableDocuments, listReadableDocuments, listableDocument, listableDocumentSummary } = await import("../server/documentAccess");
const { canReadDocument } = await import("../server/knowledge/service");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { imageSize } = await import("../server/messages/imageSize");
const { resetMessageSearchLimit } = await import("../server/messages/search");
const { sweepStaleAttachmentLinks } = await import("../server/attachments/sweep");

/**
 * Messages MSG-C files (docs/plan/MESSAGES.md §8.2, D1553, T779, T784). A file on a message is an
 * attachment link (host `message`) to a document in its uploader's Files; it is readable through every
 * document path by whoever can read the conversation NOW, and through nothing else: not other people's
 * Files lists or folders, not file search, not the MCP file tools, not sharing or relinking.
 */

let owner: Session;
let member: Session;
let outsider: Session;
let removed: Session;
let admin: Session;
let guest: Session;
let viewer: Session;
let blocked: Session;
let bot: { id: string };
let secret: Json;
let open: Json;
let dm: Json;

const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json, structured: result.structuredContent as Json | undefined };
};
const messagesKey = (userId: string, permission: "read" | "write", channelIds: string[] | null, extra: Array<{ module: string; permission: "read" | "write" }> = [], actorId?: string) =>
  createApiKey(userId, {
    name: "files key", surfaces: "both", expiresInDays: 30,
    grants: [
      ...(channelIds ? channelIds.map((id) => ({ module: "messages" as const, permission, resourceKind: "channel" as const, resourceId: id })) : [{ module: "messages" as const, permission, resourceKind: null, resourceId: null }]),
      ...extra.map((grant) => ({ module: grant.module as "files", permission: grant.permission, resourceKind: null, resourceId: null }))
    ]
  }, actorId ? { actorId } : undefined);

/** Uploads a file for a message (`?attachTo=message`) and posts it; returns the document and message ids. */
async function postFile(session: Session, channelId: string, name = `${crypto.randomUUID().slice(0, 8)}-plan.txt`, content: string | Uint8Array = "the plan", markdown = "see attached") {
  const uploaded = await upload(session, name, content, { attachTo: "message" });
  expect(uploaded.status).toBe(201);
  const posted = await api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, fileIds: [uploaded.id] });
  expect(posted.status).toBe(201);
  return { documentId: uploaded.id, messageId: posted.body.message.id as string, message: posted.body.message as Json, name };
}

/** The status of every single-document path: metadata, bytes, a byte range. */
async function paths(session: Session, documentId: string) {
  const meta = (await request(`/files/${documentId}`, {}, session)).status;
  const content = await request(`/files/${documentId}/content`, {}, session);
  await content.arrayBuffer();
  const range = await request(`/files/${documentId}/content`, { headers: { Range: "bytes=0-2" } }, session);
  await range.arrayBuffer();
  return { meta, content: content.status, range: range.status };
}
const READS = { meta: 200, content: 200, range: 206 };
const DENIED = { meta: 404, content: 404, range: 404 };

beforeAll(async () => {
  owner = await person("Files Owner");
  member = await person("Files Member");
  outsider = await person("Files Outsider");
  removed = await person("Files Removed");
  admin = await person("Files Admin", "admin");
  guest = await person("Files Guest", "guest");
  viewer = await person("Files Viewer", "viewer");
  blocked = bareUser("Files Blocked");
  bot = createIntegration({ id: admin.userId, role: "admin" }, { name: `Files Bot ${crypto.randomUUID().slice(0, 4)}`, role: "member" });
  secret = await newChannel(owner, { kind: "private" });
  open = await newChannel(owner);
  for (const channel of [secret, open]) {
    const added = await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, removed.userId, viewer.userId, blocked.userId, bot.id] });
    expect(added.status).toBe(200);
  }
  dm = await openDm(owner, [member]);
});
beforeEach(() => { resetMessagePostLimit(); resetMcpLimits(); resetMessageSearchLimit(); });

describe("posting files", () => {
  test("an upload made for a message is linked; the view lists it; a message may be files only", async () => {
    const { message, documentId, name } = await postFile(owner, secret.id);
    expect(message.files).toEqual([{ id: documentId, removed: false, name, mime: "text/plain; charset=utf-8", size: 8, previewKind: "text", width: null, height: null, url: `/api/files/${documentId}/content?disposition=inline`, downloadUrl: `/api/files/${documentId}/content` }]);
    const only = await upload(owner, "only.txt", "x", { attachTo: "message" });
    const filesOnly = await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "", fileIds: [only.id] });
    expect(filesOnly.status).toBe(201);
    expect(filesOnly.body.message.files.map((file: Json) => file.id)).toEqual([only.id]);
    expect((await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "  " })).body.code).toBe("EMPTY");
    expect(db.query("SELECT COUNT(*) AS n FROM message_files WHERE message_id = ?").get(filesOnly.body.message.id)).toEqual({ n: 1 });
  });

  test("a Files item needs confirmFiles (D396); someone else's document is FILE_NOT_FOUND; more than 10 is refused", async () => {
    const fromFiles = await upload(owner, "budget.csv", "a,b");
    const refused = await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "budget", fileIds: [fromFiles.id] });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "CONFIRM_REQUIRED", fileId: fromFiles.id, documentName: "budget.csv" });
    const confirmed = await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "budget", fileIds: [fromFiles.id], confirmFiles: true });
    expect(confirmed.status).toBe(201);
    // A member cannot attach (re-share) the owner's document anywhere, even one they can read.
    const theirs = await api(member, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "again", fileIds: [fromFiles.id], confirmFiles: true });
    expect(theirs.status).toBe(400);
    expect(theirs.body.code).toBe("FILE_NOT_FOUND");
    const many = Array.from({ length: 11 }, () => crypto.randomUUID());
    expect((await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "many", fileIds: many })).status).toBe(400);
    // Dimensions are never taken from the client.
    expect((await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "lie", fileIds: [fromFiles.id], width: 10, height: 10 })).status).toBe(400);
  });

  test("role ceiling (D71): viewers and guests read files but cannot attach; they still post text", async () => {
    expect((await upload(viewer, "v.txt", "v", { attachTo: "message" })).status).toBe(403);
    const ownDoc = await upload(owner, "o.txt", "o", { attachTo: "message" });
    const attempt = await api(viewer, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "with a file", fileIds: [ownDoc.id] });
    expect(attempt.status).toBe(403);
    expect(attempt.body.code).toBe("UPLOAD_NOT_ALLOWED");
    expect((await api(viewer, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "text is fine" })).status).toBe(201);
    expect((await api(viewer, "GET", `/messages/channels/${secret.id}`)).body.channel.you.canAttach).toBe(false);
    expect((await api(member, "GET", `/messages/channels/${secret.id}`)).body.channel.you.canAttach).toBe(true);
  });

  test("an image's width and height come from its stored bytes; huge or corrupt headers give none (T784)", async () => {
    const png = await postFile(owner, secret.id, "chart.png", makePng(64, 40), "chart");
    expect(png.message.files[0]).toMatchObject({ mime: "image/png", previewKind: "image", width: 64, height: 40 });
    const gif = await postFile(owner, secret.id, "dot.gif", GIF_1X1, "dot");
    expect(gif.message.files[0]).toMatchObject({ mime: "image/gif", width: 1, height: 1 });
    // A PNG header claiming 100000 × 100000: no dimensions recorded (and nothing decoded).
    const bomb = makePng(4, 4);
    new DataView(bomb.buffer, bomb.byteOffset).setUint32(16, 100_000);
    new DataView(bomb.buffer, bomb.byteOffset).setUint32(20, 100_000);
    const huge = await postFile(owner, secret.id, "bomb.png", bomb, "bomb");
    expect(huge.message.files[0]).toMatchObject({ width: null, height: null });
    const corrupt = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x58, 0x58, 0x58, 0x58, 0, 0, 0, 9]);
    const broken = await postFile(owner, secret.id, "broken.png", corrupt, "broken");
    expect(broken.message.files[0]).toMatchObject({ width: null, height: null });
  });

  test("the header parser: PNG, GIF, JPEG (segments walked), WebP (VP8X, VP8L, VP8); truncated and absurd inputs", () => {
    expect(imageSize(makePng(7, 3))).toEqual({ width: 7, height: 3 });
    expect(imageSize(GIF_1X1)).toEqual({ width: 1, height: 1 });
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0), 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x2c, 0x02, 0x58, 0x03, ...new Array(9).fill(0)]);
    expect(imageSize(jpeg)).toEqual({ width: 600, height: 300 });
    const riff = (chunk: string, body: number[]) => Uint8Array.from([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP"), ...Buffer.from(chunk), ...body]);
    expect(imageSize(riff("VP8X", [10, 0, 0, 0, 0, 0, 0, 0, 0x3f, 0x01, 0x00, 0xc7, 0x00, 0x00, 0, 0]))).toEqual({ width: 320, height: 200 });
    const vp8l = riff("VP8L", [0, 0, 0, 0, 0x2f, ...(() => { const bits = (99 & 0x3fff) | ((49 & 0x3fff) << 14); return [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff]; })(), 0, 0, 0, 0, 0, 0]);
    expect(imageSize(vp8l)).toEqual({ width: 100, height: 50 });
    expect(imageSize(riff("VP8 ", [0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, 0x80, 0x02, 0xe0, 0x01]))).toEqual({ width: 640, height: 480 });
    expect(imageSize(makePng(7, 3).subarray(0, 20))).toBeNull();
    expect(imageSize(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0, 0, 0, 0, 0]))).toBeNull();
    expect(imageSize(new TextEncoder().encode("GIF89a\0\0\0\0"))).toBeNull();
    expect(imageSize(new Uint8Array(0))).toBeNull();
  });
});

describe("T779 who can read a message's file", () => {
  test("private channel: members (any role) read every path; outsiders, admins, guests and removed members get 404", async () => {
    const { documentId } = await postFile(owner, secret.id);
    for (const reader of [owner, member, viewer]) expect(await paths(reader, documentId)).toEqual(READS);
    await api(owner, "DELETE", `/messages/channels/${secret.id}/members/${removed.userId}`);
    for (const stranger of [outsider, admin, guest, removed]) expect(await paths(stranger, documentId)).toEqual(DENIED);
    // A blocked member (sessions end; the predicate refuses them too) and an integration (a member: read through keys only).
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), blocked.userId);
    expect(readableDocument(documentId, blocked.userId)).toBeNull();
    db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(blocked.userId);
    expect(readableDocument(documentId, blocked.userId)).not.toBeNull();
    expect(readableDocument(documentId, bot.id)).not.toBeNull();
    await api(owner, "POST", `/messages/channels/${secret.id}/members`, { userIds: [removed.userId] });
  });

  test("a DM: its two people only; a public channel: its readers (members, people who may browse), never guests", async () => {
    const inDm = await postFile(owner, dm.id);
    for (const reader of [owner, member]) expect(await paths(reader, inDm.documentId)).toEqual(READS);
    for (const stranger of [outsider, admin, guest, viewer]) expect(await paths(stranger, inDm.documentId)).toEqual(DENIED);
    const inPublic = await postFile(owner, open.id);
    for (const reader of [owner, member, outsider, admin, viewer]) expect(await paths(reader, inPublic.documentId)).toEqual(READS);
    expect(await paths(guest, inPublic.documentId)).toEqual(DENIED);
  });

  test("nothing else widens: Files lists and folders, file search, the MCP file tools, sharing, rename, delete, usage", async () => {
    const { documentId, name } = await postFile(owner, secret.id, `zebra${crypto.randomUUID().slice(0, 6)}.txt`);
    const ownerFolder = (db.query("SELECT folder_id FROM documents WHERE id = ?").get(documentId) as { folder_id: string }).folder_id;
    const list = await api(member, "GET", "/files");
    expect(list.body.documents.map((item: Json) => item.id)).not.toContain(documentId);
    const folder = await api(member, "GET", `/files?folderId=${ownerFolder}`);
    expect((folder.body.documents ?? []).map((item: Json) => item.id)).not.toContain(documentId);
    const found = await api(member, "GET", `/search?scope=files&q=${encodeURIComponent(name.split(".")[0]!)}`);
    expect(JSON.stringify(found.body)).not.toContain(documentId);
    expect((await api(member, "GET", `/files/${documentId}/sharing`)).status).toBe(404);
    expect((await api(member, "PUT", `/files/${documentId}/sharing`, { visibility: "all_users", userIds: [] })).status).toBe(404);
    expect((await api(member, "PATCH", `/files/${documentId}`, { name: "mine.txt" })).status).toBe(404);
    expect((await api(member, "DELETE", `/files/${documentId}`)).status).toBe(404);
    expect((await api(member, "GET", `/files/${documentId}/usage`)).status).toBe(404);
    // The generic link route cannot link it anywhere (only its owner links, and `message` takes no generic links).
    expect((await api(member, "POST", `/attachments/message/${crypto.randomUUID()}`, { documentId, confirmed: true })).status).toBe(409);
    const fileKey = createApiKey(member.userId, { name: "files", surfaces: "both", expiresInDays: 30, grants: [{ module: "files", permission: "read", resourceKind: null, resourceId: null }] });
    expect((await call("get_document_metadata", { documentId }, fileKey.id)).body.code).toBe("NOT_FOUND");
    expect((await call("read_document_text", { documentId }, fileKey.id)).body.code).toBe("NOT_FOUND");
    const listed = await call("list_documents", {}, fileKey.id);
    expect(JSON.stringify(listed.body)).not.toContain(documentId);
  });

  test("list paths stay closed now the message host is SQL (review C finding 1): ⌘K search, Today, knowledge, the list predicates", async () => {
    const { documentId, name } = await postFile(owner, secret.id, `quokka${crypto.randomUUID().slice(0, 6)}.txt`);
    // The member reads it (the single-read branch) ...
    expect(readableDocument(documentId, member.userId)).not.toBeNull();
    // ... and no list or list predicate shows it.
    const everywhere = await api(member, "GET", `/search?q=${encodeURIComponent(name.split(".")[0]!)}`);
    expect(JSON.stringify(everywhere.body)).not.toContain(documentId);
    const today = await api(member, "GET", "/today");
    expect(JSON.stringify(today.body)).not.toContain(documentId);
    expect(recentListableDocuments(member.userId, 500).map((item) => item.id)).not.toContain(documentId);
    expect(listReadableDocuments(member.userId, null).map((item) => item.id)).not.toContain(documentId);
    expect(listableDocument(documentId, member.userId)).toBeNull();
    expect(listableDocumentSummary(documentId, member.userId)).toBeNull();
    expect(canReadDocument(member.userId, documentId)).toBe(false);
    // The list predicate has no host branch at all; the message host's SQL is only in the single-read one.
    expect(readableDocumentPredicate).not.toContain("hmsg");
    expect(readableSinglePredicate).toContain("hmsg");
  });

  test("keys reach a message's files through the attachment tools only within their own reach (member conversations ∩ grant; DMs when named)", async () => {
    const inSecret = await postFile(owner, secret.id);
    const inDm = await postFile(owner, dm.id);
    const inPublic = await postFile(member, open.id);
    const every = messagesKey(member.userId, "read", null);
    const listedSecret = await call("list_attachments", { hostKind: "message", hostId: inSecret.messageId }, every.id);
    expect(listedSecret.error).toBe(false);
    expect(listedSecret.body.attachments.map((item: Json) => item.id)).toEqual([inSecret.documentId]);
    expect((await call("read_attachment_text", { hostKind: "message", hostId: inSecret.messageId, documentId: inSecret.documentId }, every.id)).body.text).toBe("the plan");
    // "Every channel" never covers DMs (D1549); a grant naming the DM does.
    expect((await call("list_attachments", { hostKind: "message", hostId: inDm.messageId }, every.id)).body.code).toBe("NOT_FOUND");
    const named = messagesKey(member.userId, "read", [dm.id]);
    expect((await call("list_attachments", { hostKind: "message", hostId: inDm.messageId }, named.id)).error).toBe(false);
    expect((await call("list_attachments", { hostKind: "message", hostId: inSecret.messageId }, named.id)).body.code).toBe("NOT_FOUND");
    // A public channel the key's owner only reads (not a member): keys never reach those.
    const outsiderKey = messagesKey(outsider.userId, "read", null);
    expect((await call("list_attachments", { hostKind: "message", hostId: inPublic.messageId }, outsiderKey.id)).body.code).toBe("NOT_FOUND");
    // An integration reaches its conversations' files through its own key.
    const botKey = messagesKey(bot.id, "read", null, [], admin.userId);
    expect((await call("list_attachments", { hostKind: "message", hostId: inSecret.messageId }, botKey.id)).error).toBe(false);
    // Read tools carry the files.
    const read = await call("get_message", { messageId: inSecret.messageId }, every.id);
    expect(read.structured?.message.files).toEqual([expect.objectContaining({ id: inSecret.documentId, name: inSecret.name, url: expect.stringContaining(`/api/files/${inSecret.documentId}/content`) })]);
  });

  test("keys attach their owner's attachment uploads only with files:write; Files items are refused", async () => {
    const plain = messagesKey(owner.userId, "write", null);
    const upload1 = await upload(owner, "k.txt", "k", { attachTo: "message" });
    const refused = await call("post_message", { channelId: secret.id, text: "with file", fileIds: [upload1.id] }, plain.id);
    expect(refused.body.code).toBe("SCOPE_REQUIRED");
    const withFiles = messagesKey(owner.userId, "write", null, [{ module: "files", permission: "write" }]);
    const posted = await call("post_message", { channelId: secret.id, text: "with file", fileIds: [upload1.id] }, withFiles.id);
    expect(posted.error).toBe(false);
    expect(posted.body.message.files.map((file: Json) => file.id)).toEqual([upload1.id]);
    const filesItem = await upload(owner, "files-item.txt", "f");
    const notAttachment = await call("post_message", { channelId: secret.id, text: "x", fileIds: [filesItem.id] }, withFiles.id);
    expect(notAttachment.error).toBe(true);
    expect(notAttachment.body.details?.reason ?? notAttachment.body.reason).toBe("FILE_NOT_FOUND");
    const reply = await call("reply_in_thread", { messageId: posted.body.message.id, text: "reply", fileIds: [(await upload(owner, "r.txt", "r", { attachTo: "message" })).id] }, withFiles.id);
    expect(reply.error).toBe(false);
    expect(reply.body.message.files).toHaveLength(1);
  });
});

describe("T779 access ends", () => {
  test("removing a file by edit, deleting the message, the uploader binning the document, leaving", async () => {
    const edited = await postFile(owner, secret.id);
    const patch = await api(owner, "PATCH", `/messages/messages/${edited.messageId}`, { removeFileIds: [edited.documentId] });
    expect(patch.status).toBe(200);
    expect(patch.body.message.files).toEqual([]);
    expect(await paths(member, edited.documentId)).toEqual(DENIED);
    expect(await paths(owner, edited.documentId)).toEqual(READS);
    // Removing the last file of a files-only message without text is EMPTY.
    const lone = await upload(owner, "lone.txt", "l", { attachTo: "message" });
    const filesOnly = await api(owner, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "", fileIds: [lone.id] });
    expect((await api(owner, "PATCH", `/messages/messages/${filesOnly.body.message.id}`, { removeFileIds: [lone.id] })).body.code).toBe("EMPTY");

    const deleted = await postFile(owner, secret.id);
    expect((await api(owner, "DELETE", `/messages/messages/${deleted.messageId}`)).status).toBe(200);
    expect(await paths(member, deleted.documentId)).toEqual(DENIED);
    expect(db.query("SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id = ?").get(deleted.messageId)).toEqual({ n: 0 });
    expect(db.query("SELECT deleted_at FROM documents WHERE id = ?").get(deleted.documentId)).toEqual({ deleted_at: null });

    const binned = await postFile(owner, secret.id);
    expect((await api(owner, "DELETE", `/files/${binned.documentId}`)).status).toBe(200);
    expect(await paths(member, binned.documentId)).toEqual(DENIED);
    const view = await api(member, "GET", `/messages/messages/${binned.messageId}`);
    expect(view.body.message.files).toEqual([{ id: binned.documentId, removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null }]);
    // The uploader may always withdraw their own file from the message (the generic route); the mirror row goes with it.
    const withdrawn = await postFile(owner, secret.id);
    expect((await api(owner, "DELETE", `/attachments/message/${withdrawn.messageId}/${withdrawn.documentId}`)).status).toBe(200);
    expect(db.query("SELECT COUNT(*) AS n FROM message_files WHERE message_id = ?").get(withdrawn.messageId)).toEqual({ n: 0 });
    expect(await paths(member, withdrawn.documentId)).toEqual(DENIED);

    const kept = await postFile(owner, secret.id);
    const leaver = await person("Files Leaver");
    await api(owner, "POST", `/messages/channels/${secret.id}/members`, { userIds: [leaver.userId] });
    expect(await paths(leaver, kept.documentId)).toEqual(READS);
    expect((await api(leaver, "POST", `/messages/channels/${secret.id}/leave`)).status).toBe(200);
    expect(await paths(leaver, kept.documentId)).toEqual(DENIED);
  });

  test("while the channel is in the Bin nobody reads its files through it; a restore brings them back; public → private drops outside readers", async () => {
    const channel = await newChannel(owner);
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
    const file = await postFile(owner, channel.id);
    expect(await paths(outsider, file.documentId)).toEqual(READS);
    expect((await api(owner, "POST", `/messages/channels/${channel.id}/convert`, { to: "private" })).status).toBe(200);
    expect(await paths(outsider, file.documentId)).toEqual(DENIED);
    expect(await paths(member, file.documentId)).toEqual(READS);
    expect((await api(owner, "DELETE", `/messages/channels/${channel.id}`)).status).toBe(200);
    expect(await paths(member, file.documentId)).toEqual(DENIED);
    // The uploader still has their own document in Files.
    expect(await paths(owner, file.documentId)).toEqual(READS);
    expect((await api(owner, "POST", `/bin/channel/${channel.id}/restore`)).status).toBe(200);
    expect(await paths(member, file.documentId)).toEqual(READS);
  });

  test("the stale-link sweep drops links of a tombstone; purging a message drops its links and mirror rows", async () => {
    const root = await postFile(owner, secret.id);
    await api(member, "POST", `/messages/channels/${secret.id}/messages`, { markdown: "a reply", threadRootId: root.messageId });
    // A hand-made tombstone that kept a link (as if written by an older build): the sweep removes it.
    db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, part_id, position, linked_by, created_at) SELECT 'message', ?, id, NULL, 9, owner_id, created_at FROM documents WHERE id = ?")
      .run(root.messageId, (await upload(owner, "x.txt", "x", { attachTo: "message" })).id);
    db.query("UPDATE messages SET deleted_at = ?, body_md = '', text_fallback = '', blocks_json = NULL WHERE id = ?").run(new Date().toISOString(), root.messageId);
    sweepStaleAttachmentLinks();
    expect(db.query("SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id = ?").get(root.messageId)).toEqual({ n: 0 });
    const other = await postFile(owner, secret.id);
    db.query("DELETE FROM messages WHERE id = ?").run(other.messageId);
    expect(db.query("SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id = ?").get(other.messageId)).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM message_files WHERE message_id = ?").get(other.messageId)).toEqual({ n: 0 });
  });
});
