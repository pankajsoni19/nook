import { beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";
import { retireUsersAfterFile } from "./support/retireUsers";
import { api, contentStatus, filesList, listOn, metadataStatus, upload } from "./support/attachments";

/**
 * T862 (BL-7): a file referenced only by a note's unpublished draft is not reachable by a person who
 * may only read the published note. Links are derived on publish (D408), never from a draft, so the
 * reader's answers for such a file are the same as for an unknown id, on every route that serves a file.
 */

retireUsersAfterFile();
beforeAll(async () => {
  const admin = await createUser("BL7 file admin");
  db.query("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.userId);
});

type Json = Record<string, any>;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP4z8DwHxkzEC0AAPVGD/Hh+ukpAAAAAElFTkSuQmCC", "base64");
const image = (id: string, alt = "photo.png") => `![${alt}](/api/files/${id}/content?disposition=inline)`;
const UNKNOWN = "00000000-0000-4000-8000-00000000abcd";

async function draft(session: Session, noteId: string, markdown: string) {
  const note = (await api(session, "GET", `/notes/${noteId}`)).body.note as Json;
  const saved = await api(session, "PUT", `/notes/${noteId}/draft`, { revision: note.draft_revision ?? null, markdown });
  expect(saved.status).toBe(200);
  return saved.body.revision as number;
}

async function publish(session: Session, noteId: string, markdown: string) {
  const revision = await draft(session, noteId, markdown);
  expect((await api(session, "POST", `/notes/${noteId}/publish`, { revision })).status).toBe(200);
}

/** Every way a person could reach a file by id: bytes (download, inline, HEAD), metadata, the note's list, Files. */
async function reach(session: Session, noteId: string, documentId: string) {
  const head = (await request(`/files/${documentId}/content`, { method: "HEAD" }, session)).status;
  const inline = (await request(`/files/${documentId}/content?disposition=inline`, {}, session)).status;
  const listed = JSON.stringify((await listOn(session, "note", noteId)).body ?? {}).includes(documentId);
  return { content: await contentStatus(session, documentId), head, inline, metadata: await metadataStatus(session, documentId), listed, inFiles: (await filesList(session)).includes(documentId) };
}

const hidden = { content: 404, head: 404, inline: 404, metadata: 404, listed: false, inFiles: false };
const open = { content: 200, head: 200, inline: 200, metadata: 200, listed: true, inFiles: false };

describe("a note's draft-only files stay hidden from readers (T862)", () => {
  test("published v1, then an image only in the draft: 404 for a reader like an unknown id; 200 after publish", async () => {
    const owner = await createUser("BL7 file owner");
    const viewer = await createUser("BL7 file viewer");
    const editor = await createUser("BL7 file editor");
    const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
    expect((await api(owner, "PUT", `/notes/${noteId}/sharing`, { visibility: "selected", userIds: [viewer.userId, editor.userId] })).status).toBe(200);
    db.query("UPDATE note_shares SET level = 'edit' WHERE note_id = ? AND user_id = ?").run(noteId, editor.userId);

    const kept = (await upload(owner, "kept.png", PNG, { attachTo: "note" })).id;
    await publish(owner, noteId, `# Trip\n\n${image(kept, "kept.png")}`);
    expect(await reach(viewer, noteId, kept)).toEqual(open);

    // The draft drops `kept` and adds `secret`: the reader still opens `kept`, never `secret`.
    const secret = (await upload(owner, "secret.png", PNG, { attachTo: "note" })).id;
    await draft(owner, noteId, `# Trip\n\n${image(secret, "secret.png")}`);
    expect(await reach(viewer, noteId, secret)).toEqual(hidden);
    expect(await reach(viewer, noteId, UNKNOWN)).toEqual(hidden);
    expect(await reach(viewer, noteId, kept)).toEqual(open);
    // The error bodies are the same as for an unknown id.
    const unknownBody = await (await request(`/files/${UNKNOWN}/content`, {}, viewer)).text();
    expect(await (await request(`/files/${secret}/content`, {}, viewer)).text()).toBe(unknownBody);
    expect(await (await request(`/files/${secret}`, {}, viewer)).text()).toBe(await (await request(`/files/${UNKNOWN}`, {}, viewer)).text());
    // The reader cannot read the draft that names it, nor the file's "where used".
    expect(JSON.stringify((await api(viewer, "GET", `/notes/${noteId}`)).body)).not.toContain(secret);
    expect((await api(viewer, "GET", `/files/${secret}/usage`)).status).toBe(404);
    // Editors are as before: the owner's draft-only file opens for them only once published.
    expect(await contentStatus(editor, secret)).toBe(404);
    expect(await contentStatus(owner, secret)).toBe(200);

    // Published: the reader opens `secret`; `kept` left the published text, so its link went with it.
    await api(owner, "POST", `/notes/${noteId}/publish`, { revision: (await api(owner, "GET", `/notes/${noteId}`)).body.note.draft_revision });
    expect(await reach(viewer, noteId, secret)).toEqual(open);
    expect(await reach(editor, noteId, secret)).toEqual(open);
    expect(await contentStatus(viewer, kept)).toBe(404);
  }, 30_000);

  test("a never-published note's files: 404 for a reader like an unknown id", async () => {
    const owner = await createUser("BL7 unpublished owner");
    const viewer = await createUser("BL7 unpublished viewer");
    const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
    expect((await api(owner, "PUT", `/notes/${noteId}/sharing`, { visibility: "selected", userIds: [viewer.userId] })).status).toBe(200);
    const picture = (await upload(owner, "draft.png", PNG, { attachTo: "note" })).id;
    await draft(owner, noteId, `# Plan\n\n${image(picture)}`);
    expect(await reach(viewer, noteId, picture)).toEqual(hidden);
    expect((await listOn(viewer, "note", noteId)).status).toBe((await listOn(viewer, "note", UNKNOWN)).status);
  }, 30_000);

  test("a link row on a never-published note grants nothing: the note host's published-version check (BL-8)", async () => {
    const owner = await createUser("BL8 link-row owner");
    const viewer = await createUser("BL8 link-row viewer");
    const editor = await createUser("BL8 link-row editor");
    const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
    expect((await api(owner, "PUT", `/notes/${noteId}/sharing`, { visibility: "selected", userIds: [viewer.userId, editor.userId] })).status).toBe(200);
    db.query("UPDATE note_shares SET level = 'edit' WHERE note_id = ? AND user_id = ?").run(noteId, editor.userId);
    const picture = (await upload(owner, "private.png", PNG)).id;
    expect((db.query("SELECT current_version FROM notes WHERE id = ?").get(noteId) as { current_version: number }).current_version).toBe(0);
    // Links are only written on publish (D408); this row stands in for one that got there any other way.
    db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, part_id, position, linked_by, created_at) VALUES ('note', ?, ?, NULL, 0, ?, ?)")
      .run(noteId, picture, owner.userId, new Date().toISOString());

    const bodies = async (session: Session, id: string) => ({
      content: await (await request(`/files/${id}/content`, {}, session)).text(),
      inline: await (await request(`/files/${id}/content?disposition=inline`, {}, session)).text(),
      metadata: await (await request(`/files/${id}`, {}, session)).text(),
    });
    // A reader never sees an unpublished note at all; an editor does (readableNotePredicate), so for an
    // editor only the host's `current_version >= 1` keeps the link from opening the owner's private file.
    for (const person of [viewer, editor]) {
      const status = { content: await contentStatus(person, picture), head: (await request(`/files/${picture}/content`, { method: "HEAD" }, person)).status, inline: (await request(`/files/${picture}/content?disposition=inline`, {}, person)).status, metadata: await metadataStatus(person, picture) };
      expect(status).toEqual({ content: 404, head: 404, inline: 404, metadata: 404 });
      const unknown = await bodies(person, UNKNOWN);
      const known = await bodies(person, picture);
      expect(known.content).toBe(unknown.content.replace(UNKNOWN, picture));
      expect(known.inline).toBe(unknown.inline.replace(UNKNOWN, picture));
      expect(known.metadata).toBe(unknown.metadata.replace(UNKNOWN, picture));
    }
    expect(await contentStatus(owner, picture)).toBe(200);
    expect(await metadataStatus(owner, picture)).toBe(200);
  }, 30_000);
});
