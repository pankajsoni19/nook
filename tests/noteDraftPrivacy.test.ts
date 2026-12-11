import { beforeAll, describe, expect, test } from "bun:test";
import { createUser, request, type Session } from "./support/harness";
import { api } from "./support/attachments";
import { saveIndicatorLabel } from "../src/notes/NotesApp";

/**
 * Whether a note has an unpublished draft is told only to people who may edit it: a viewer or a
 * commenter reads the published text and sees neither the draft flag nor its revision (TODO L131).
 */

type Json = Record<string, any>;

let owner: Session;
let editor: Session;
let commenter: Session;
let viewer: Session;
let noteId: string;

async function save(session: Session, id: string, markdown: string) {
  const note = (await api(session, "GET", `/notes/${id}`)).body.note;
  return api(session, "PUT", `/notes/${id}/draft`, { revision: note.draft_revision ?? null, markdown });
}

beforeAll(async () => {
  owner = await createUser("Dp owner");
  editor = await createUser("Dp editor");
  commenter = await createUser("Dp commenter");
  viewer = await createUser("Dp viewer");
  noteId = (await api(owner, "POST", "/notes", {})).body.note.id;
  const first = await save(owner, noteId, "# Plan\n\nPublished text.");
  expect((await api(owner, "POST", `/notes/${noteId}/publish`, { revision: first.body.revision })).status).toBe(200);
  const sheet = await request(`/notes/${noteId}/access`, {}, owner);
  const shared = await request(`/notes/${noteId}/access`, {
    method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! },
    body: JSON.stringify({ audience: "selected", groups: [], people: [{ id: editor.userId, level: "edit" }, { id: commenter.userId, level: "comment" }, { id: viewer.userId, level: "view" }] })
  }, owner);
  expect(shared.status).toBe(200);
  // An unpublished draft waits on top of version 1.
  expect((await save(owner, noteId, "# Plan\n\nSecret unpublished text.")).status).toBe(200);
});

describe("the draft flag on a shared note", () => {
  test("the owner and an editor are told a draft exists", async () => {
    for (const session of [owner, editor]) {
      const note = (await api(session, "GET", `/notes/${noteId}`)).body.note as Json;
      expect(note.hasDraft).toBe(true);
      expect(note.draft_revision).not.toBeNull();
    }
  });

  test("a viewer and a commenter get the published text with no draft flag, revision or checksum", async () => {
    for (const session of [viewer, commenter]) {
      const note = (await api(session, "GET", `/notes/${noteId}`)).body.note as Json;
      expect(note.markdown).toContain("Published text.");
      expect(note.hasDraft).toBe(false);
      expect(note.hasDelta).toBe(false);
      expect(note.draft_revision).toBeNull();
      expect(note.draft_checksum).toBeNull();
      expect(note.draftMcpKeyName).toBeNull();
    }
  });

  test("the notes list carries the draft revision for the owner only", async () => {
    const row = async (session: Session) => ((await api(session, "GET", "/notes")).body.notes as Json[]).find((item) => item.id === noteId)!;
    expect((await row(owner)).draft_revision).not.toBeNull();
    for (const session of [viewer, commenter, editor]) expect((await row(session)).draft_revision).toBeNull();
  });
});

describe("saveIndicatorLabel", () => {
  const base = { hasDraft: true, current_version: 3 };
  test("\"Draft saved\" for the owner and an editor", () => {
    expect(saveIndicatorLabel({ ...base, isOwner: true, canEdit: true }, "saved")).toBe("Draft saved");
    expect(saveIndicatorLabel({ ...base, isOwner: false, canEdit: true }, "saved")).toBe("Draft saved");
  });
  test("the published version for a reader who cannot edit, even if a draft flag arrives", () => {
    expect(saveIndicatorLabel({ ...base, isOwner: false, canEdit: false }, "saved")).toBe("Version 3");
  });
});
