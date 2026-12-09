import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";

const { resetMessagePostLimit } = await import("../server/messages/routes");

/**
 * T807 (docs/plan/MESSAGES.md §11.3): a removed chip's upload goes to the Bin at once through
 * `DELETE /api/messages/uploads/:id`: only the uploader's own, only a fresh Attachments-folder upload
 * nothing holds yet, never a Files item; 404 for everything else; sending the file and removing its
 * chip at the same time ends with a message with the file or with no message, never one pointing at
 * nothing.
 */

let alice: Session;
let bob: Session;
let room: Json;

const discard = (session: Session, id: string) => api(session, "DELETE", `/messages/uploads/${id}`);
const draft = async (session: Session, name = "draft.txt") => {
  const uploaded = await upload(session, name, "draft contents", { attachTo: "message" });
  expect(uploaded.status).toBe(201);
  return uploaded.id;
};
const binned = (id: string) => (db.query("SELECT deleted_at FROM documents WHERE id = ?").get(id) as { deleted_at: string | null }).deleted_at !== null;

beforeAll(async () => {
  alice = await person("Du Alice");
  bob = await person("Du Bob");
  room = await newChannel(alice);
  await api(alice, "POST", `/messages/channels/${room.id}/members`, { userIds: [bob.userId] });
});
beforeEach(() => resetMessagePostLimit());

describe("T807 a removed chip's upload", () => {
  test("the uploader's own fresh draft upload goes to the Bin; a second time is 404", async () => {
    const id = await draft(alice);
    const first = await discard(alice, id);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ deleted: true });
    expect(binned(id)).toBe(true);
    expect((await discard(alice, id)).status).toBe(404);
  });

  test("404 alike for another person's upload, a Files item, an upload a message holds, an old one, a made-up id", async () => {
    const theirs = await draft(alice);
    const other = await discard(bob, theirs);
    const filesItem = await upload(alice, "plan.txt", "a Files item");
    expect(filesItem.status).toBe(201);
    const held = await draft(alice, "held.txt");
    expect((await api(alice, "POST", `/messages/channels/${room.id}/messages`, { markdown: "with a file", fileIds: [held] })).status).toBe(201);
    const old = await draft(alice, "old.txt");
    db.query("UPDATE documents SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString(), old);
    const answers = [other, await discard(alice, filesItem.id), await discard(alice, held), await discard(alice, old), await discard(alice, crypto.randomUUID()), await discard(alice, "not-an-id")];
    for (const answer of answers) {
      expect(answer.status).toBe(404);
      expect(answer.body).toEqual(other.body);
    }
    for (const id of [theirs, filesItem.id, held, old]) expect(binned(id)).toBe(false);
  });

  test("L1 (D1603): a fresh unlinked upload made for another host (note, event, card, row, chat, comment, whiteboard) is 404 and stays", async () => {
    const reference = await discard(alice, crypto.randomUUID());
    for (const host of ["note", "event", "card", "row", "chat_message", "item_comment", "whiteboard"]) {
      const uploaded = await upload(alice, `${host}.txt`, "made for another host", { attachTo: host });
      expect(uploaded.status).toBe(201);
      const answer = await discard(alice, uploaded.id);
      expect({ host, status: answer.status, body: answer.body }).toEqual({ host, status: 404, body: reference.body });
      expect(binned(uploaded.id)).toBe(false);
    }
  });

  test("sending and removing the chip at once: a message with the file, or no message; never a message pointing at nothing", async () => {
    const outcomes = new Set<string>();
    for (let round = 0; round < 12; round += 1) {
      resetMessagePostLimit();
      const id = await draft(alice, `race-${round}.txt`);
      const [posted, removed] = await Promise.all([
        api(alice, "POST", `/messages/channels/${room.id}/messages`, { markdown: `race ${round}`, fileIds: [id] }),
        discard(alice, id)
      ]);
      if (posted.status === 201) {
        expect(removed.status).toBe(404);
        expect(binned(id)).toBe(false);
        expect(posted.body.message.files.map((file: Json) => file.id)).toEqual([id]);
        outcomes.add("message");
      } else {
        expect(removed.status).toBe(200);
        expect(posted.body.code).toBe("FILE_NOT_FOUND");
        expect(db.query("SELECT 1 FROM attachment_links WHERE document_id = ?").get(id)).toBeNull();
        outcomes.add("no message");
      }
    }
    // Whatever the order, no message of Alice's links a binned file.
    expect(db.query(`SELECT COUNT(*) AS n FROM attachment_links l JOIN documents d ON d.id = l.document_id JOIN messages m ON m.id = l.host_id
      WHERE l.host_kind = 'message' AND m.channel_id = ? AND d.deleted_at IS NOT NULL`).get(room.id)).toEqual({ n: 0 });
    expect(outcomes.size).toBeGreaterThan(0);
  });
});
