import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, request, type Session } from "./support/harness";
import { api, newChannel, person, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";
import { retireUsersAfterFile } from "./support/retireUsers";

/**
 * MSG-K (D1623): a blocked person (`users.disabled_at` set, docs/plan/MESSAGES.md §5.1) reads no file on
 * a message over HTTP: not its metadata, its bytes, a byte range, nor the message's attachment list
 * (host `message`), and each answer is the one a file that never existed gets (no existence leak).
 * Unblocked, the same session reads them again: the block alone did it.
 */

retireUsersAfterFile();
let owner: Session;
let blockee: Session;
let documentId = "";
let messageId = "";

const setBlocked = (userId: string, blocked: boolean) =>
  db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(blocked ? new Date().toISOString() : null, userId);

/** Status and body of every path a message's file is read through. */
async function reads(session: Session, fileId: string, hostId: string) {
  const out: Json = {};
  for (const [name, path, init] of [
    ["meta", `/files/${fileId}`, {}],
    ["content", `/files/${fileId}/content`, {}],
    ["range", `/files/${fileId}/content`, { headers: { Range: "bytes=0-2" } }],
    ["list", `/attachments/message/${hostId}`, {}]
  ] as const) {
    const response = await request(path, init, session);
    out[name] = { status: response.status, body: response.status === 200 || response.status === 206 ? "(content)" : await response.text() };
    if (response.bodyUsed === false) await response.arrayBuffer();
  }
  return out;
}

beforeAll(async () => {
  await person("Bf Admin", "admin");
  owner = await person("Bf Owner");
  blockee = await person("Bf Blockee");
  const channel = await newChannel(owner, { kind: "private" });
  expect((await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [blockee.userId] })).status).toBeLessThan(300);
  const uploaded = await upload(owner, "blocked-plan.txt", "the plan", { attachTo: "message" });
  expect(uploaded.status).toBe(201);
  const posted = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "see attached", fileIds: [uploaded.id] });
  expect(posted.status).toBe(201);
  documentId = uploaded.id;
  messageId = posted.body.message.id;
});
afterAll(() => { setBlocked(blockee.userId, false); });

describe("a blocked member and a message's files over HTTP", () => {
  test("before the block the member reads every path", async () => {
    const before = await reads(blockee, documentId, messageId);
    expect([before.meta.status, before.content.status, before.range.status, before.list.status]).toEqual([200, 200, 206, 200]);
  });

  test("blocked: every path refuses, exactly as for a file and message that never existed", async () => {
    setBlocked(blockee.userId, true);
    try {
      const real = await reads(blockee, documentId, messageId);
      const never = await reads(blockee, crypto.randomUUID(), crypto.randomUUID());
      for (const name of ["meta", "content", "range", "list"]) {
        expect({ name, status: real[name].status }).not.toEqual({ name, status: 200 });
        expect({ name, status: real[name].status }).not.toEqual({ name, status: 206 });
      }
      expect(real).toEqual(never);
      // The uploader still reads them: the refusal is the blocked person's alone.
      const own = await reads(owner, documentId, messageId);
      expect([own.meta.status, own.content.status, own.range.status, own.list.status]).toEqual([200, 200, 206, 200]);
    } finally { setBlocked(blockee.userId, false); }
  });

  test("unblocked, the same session reads them again", async () => {
    const after = await reads(blockee, documentId, messageId);
    expect([after.meta.status, after.content.status, after.range.status, after.list.status]).toEqual([200, 200, 206, 200]);
  });
});
