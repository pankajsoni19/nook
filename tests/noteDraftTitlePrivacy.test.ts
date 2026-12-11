import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, origin, request, type Session } from "./support/harness";
import { api, userWithRole } from "./support/attachments";
import { addRow, call, newCollection, shareCollection } from "./support/collections";

const { createApiKey } = await import("../server/apiKeys");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetSearchRateLimit } = await import("../server/searchRoutes");
const { resetTodayRateLimit } = await import("../server/today/rateLimit");
const { callerNoteTitleSql, callerNoteUpdatedAtSql, editableNote, editableNotePredicate, readableNote } = await import("../server/access");
const { sharedItem } = await import("../server/mail/resolve");
const { workKindAdapter } = await import("../server/links/adapters");
const { HOSTS } = await import("../server/attachments/hosts");
const { integrationResources } = await import("../server/team/serviceAccounts");

/**
 * D1764, T862: a person who may not edit a note learns nothing of its unpublished draft. Its title
 * and "updated" time come from the published version on every surface (lists, the note itself,
 * search, Today, MCP/REST, mail, link titles), and a note that was never published does not exist
 * for them: absent from every list and answered with the same 404 as an unknown id. Editors and
 * the owner are unchanged.
 */

type Json = Record<string, any>;

let owner: Session;
let editor: Session;
let commenter: Session;
let viewer: Session;
let stranger: Session;
let viewerRole: Session;
let token: string;
let noteId: string;
let otherId: string;
let folderId: string;
let hiddenId: string;
let publishedAt: string;

const PUBLISHED = "Q3 plan";
const DRAFT = "Q3 plan – layoffs";

async function save(session: Session, id: string, markdown: string) {
  const note = (await api(session, "GET", `/notes/${id}`)).body.note;
  const saved = await api(session, "PUT", `/notes/${id}/draft`, { revision: note.draft_revision ?? null, markdown });
  expect(saved.status).toBe(200);
  return saved.body as { revision: number };
}

async function publish(session: Session, id: string, markdown: string) {
  const saved = await save(session, id, markdown);
  expect((await api(session, "POST", `/notes/${id}/publish`, { revision: saved.revision })).status).toBe(200);
}

async function share(kind: "notes" | "folders", id: string, people: Array<{ id: string; level: string }>) {
  const sheet = await request(`/${kind}/${id}/access`, {}, owner);
  const shared = await request(`/${kind}/${id}/access`, {
    method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! },
    body: JSON.stringify({ audience: "selected", groups: [], people })
  }, owner);
  expect(shared.status).toBe(200);
}

const versionTime = (id: string) => (db.query("SELECT created_at FROM note_versions WHERE note_id = ? ORDER BY version_number DESC LIMIT 1").get(id) as { created_at: string }).created_at;
const rowTime = (id: string) => (db.query("SELECT updated_at FROM notes WHERE id = ?").get(id) as { updated_at: string }).updated_at;
const listed = async (session: Session, query = "") => (await api(session, "GET", `/notes${query}`)).body.notes as Json[];
const row = async (session: Session, id: string) => (await listed(session)).find((item) => item.id === id);

async function rest(tool: string, body: unknown = {}) {
  const response = await fetch(`${origin}/api/v1/tools/${tool}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as Json };
}

beforeEach(() => { resetSearchRateLimit(); resetMcpLimits(); resetTodayRateLimit(); });

beforeAll(async () => {
  owner = await createUser("Dt owner");
  editor = await createUser("Dt editor");
  commenter = await createUser("Dt commenter");
  viewer = await createUser("Dt viewer");
  stranger = await createUser("Dt stranger");
  // A read-only Team role holding an `edit` share is still a reader (the role is a ceiling).
  viewerRole = await userWithRole("Dt read-only role", "viewer");
  const people = [{ id: editor.userId, level: "edit" }, { id: commenter.userId, level: "comment" }, { id: viewer.userId, level: "view" }, { id: viewerRole.userId, level: "edit" }];

  // Two published notes; `otherId` is published later, so it is newer until a draft moves `noteId`.
  noteId = (await api(owner, "POST", "/notes", {})).body.note.id;
  await publish(owner, noteId, `# ${PUBLISHED}\n\nPublished text.`);
  publishedAt = versionTime(noteId);
  await Bun.sleep(5);
  otherId = (await api(owner, "POST", "/notes", {})).body.note.id;
  await publish(owner, otherId, "# Other note\n\nAlso published.");
  await share("notes", noteId, people);
  await share("notes", otherId, people);
  await Bun.sleep(5);
  // The unpublished draft on top of version 1 renames the note and moves its updated time.
  await save(owner, noteId, `# ${DRAFT}\n\nSecret unpublished text.`);

  // A never-published note in a shared folder.
  folderId = (await api(owner, "POST", "/folders", { name: `Dt shared ${crypto.randomUUID().slice(0, 6)}` })).body.folder.id;
  await share("folders", folderId, people);
  hiddenId = (await api(owner, "POST", "/notes", { folderId })).body.note.id;
  await save(owner, hiddenId, "# Secret reorg\n\nNot published yet.");

  token = createApiKey(viewer.userId, { name: "Dt read key", surfaces: "rest", grants: [{ module: "notes", permission: "read", resourceKind: null, resourceId: null }], expiresInDays: 30 }).token;
});

const readers = () => [commenter, viewer, viewerRole];
const editors = () => [owner, editor];

describe("a published note with a newer draft", () => {
  test("the precondition: the draft renamed the note and moved its time", () => {
    expect(rowTime(noteId) > publishedAt).toBe(true);
    expect((db.query("SELECT title FROM notes WHERE id = ?").get(noteId) as { title: string }).title).toBe(DRAFT);
  });

  test("GET /api/notes: readers see the published title and time, editors the draft's", async () => {
    for (const session of readers()) {
      const item = (await row(session, noteId))!;
      expect(item.title).toBe(PUBLISHED);
      expect(item.updated_at).toBe(publishedAt);
    }
    for (const session of editors()) {
      const item = (await row(session, noteId))!;
      expect(item.title).toBe(DRAFT);
      expect(item.updated_at).toBe(rowTime(noteId));
    }
  });

  test("GET /api/notes/:id: readers get the published title and time, editors the draft's", async () => {
    for (const session of readers()) {
      const note = (await api(session, "GET", `/notes/${noteId}`)).body.note as Json;
      expect(note.title).toBe(PUBLISHED);
      expect(note.updated_at).toBe(publishedAt);
      expect(note.markdown).toContain("Published text.");
      expect(JSON.stringify(note)).not.toContain("layoffs");
    }
    for (const session of editors()) {
      const note = (await api(session, "GET", `/notes/${noteId}`)).body.note as Json;
      expect(note.title).toBe(DRAFT);
      expect(note.updated_at).toBe(rowTime(noteId));
    }
  });

  test("a further draft save changes nothing a reader sees", async () => {
    const before = await row(viewer, noteId);
    await Bun.sleep(5);
    await save(owner, noteId, `# ${DRAFT}\n\nSecret unpublished text, again.`);
    expect(await row(viewer, noteId)).toEqual(before!);
  });

  test("readers' lists keep the published order; the owner's follows the draft save", async () => {
    const order = (notes: Json[]) => notes.map((item) => item.id).filter((id) => id === noteId || id === otherId);
    expect(order(await listed(owner))).toEqual([noteId, otherId]);
    for (const session of readers()) expect(order(await listed(session))).toEqual([otherId, noteId]);
  });

  test("search: a word only in the draft title finds nothing for readers and the owner's draft; times are the published one", async () => {
    for (const session of readers()) {
      const found = (await api(session, "GET", "/search?q=layoffs&scope=notes")).body.results as Json[];
      expect(found.map((hit) => hit.id)).not.toContain(noteId);
      const plan = ((await api(session, "GET", "/search?q=Published&scope=notes")).body.results as Json[]).find((hit) => hit.id === noteId)!;
      expect(plan.updated_at).toBe(publishedAt);
      const everywhere = await api(session, "GET", "/search?q=layoffs&scope=all");
      expect(JSON.stringify(everywhere.body)).not.toContain(noteId);
    }
    expect(((await api(owner, "GET", "/search?q=layoffs&scope=notes")).body.results as Json[]).map((hit) => hit.id)).toContain(noteId);
  });

  test("Today's recent notes name the published title and time for a reader", async () => {
    const today = (await api(viewer, "GET", "/today?tz=UTC&sections=notesRecent")).body as Json;
    const items = today.sections.notesRecent.items as Json[];
    const item = items.find((entry) => entry.id === noteId)!;
    expect(JSON.stringify(today)).not.toContain("layoffs");
    expect(item.title).toBe(PUBLISHED);
    expect(item.updated_at).toBe(publishedAt);
    expect(items.map((entry) => entry.id)).not.toContain(hiddenId);
  });

  test("REST/MCP list_notes and search_notes with a reader's key: published title and time", async () => {
    const list = await rest("list_notes");
    expect(list.status).toBe(200);
    const item = (list.body.notes as Json[]).find((entry) => entry.id === noteId)!;
    expect(item.title).toBe(PUBLISHED);
    expect(item.updated_at).toBe(publishedAt);
    const ids = (list.body.notes as Json[]).map((entry) => entry.id);
    expect(ids.indexOf(otherId)).toBeLessThan(ids.indexOf(noteId));
    const search = await rest("search_notes", { query: "Published" });
    expect((search.body.results as Json[]).find((hit) => hit.id === noteId)!.updated_at).toBe(publishedAt);
    expect(((await rest("search_notes", { query: "layoffs" })).body.results as Json[]).length).toBe(0);
  });

  test("a collection row linking the note names it by the published title for a reader", async () => {
    const collection = await newCollection(owner, { name: "Dt plans", fields: [{ name: "Name", type: "text" }, { name: "Note", type: "note" }] });
    const [name, note] = collection.fields;
    const added = await addRow(owner, collection.id, { [name!.id]: "Plan", [note!.id]: noteId });
    await shareCollection(owner, collection.id, "selected", [viewer.userId]);
    expect((await call(owner, "GET", `/rows/${added.id}`)).body.row.links[note!.id]).toEqual({ id: noteId, title: DRAFT });
    expect((await call(viewer, "GET", `/rows/${added.id}`)).body.row.links[note!.id]).toEqual({ id: noteId, title: PUBLISHED });
  });

  test("names resolved for other modules (mail, link titles, server helpers) are the published title", () => {
    expect(sharedItem("note", noteId, viewer.userId)?.title).toBe(PUBLISHED);
    // Files' "where is this used" names a host note as its file's owner may see it.
    expect(HOSTS.note.title(noteId, viewer.userId)).toBe(PUBLISHED);
    expect(HOSTS.note.title(noteId, owner.userId)).toBe(DRAFT);
    // An integration's resource picker lists what is shared with it, by the title it may see.
    expect(integrationResources(viewer.userId, "notes", owner.userId).find((item) => item.value === `note:${noteId}`)?.label).toBe(PUBLISHED);
    expect(integrationResources(viewer.userId, "notes", owner.userId).map((item) => item.value)).not.toContain(`note:${hiddenId}`);
    expect(workKindAdapter("note")!.resolve([noteId], { userId: viewer.userId }).get(noteId)?.title).toBe(PUBLISHED);
    for (const session of readers()) {
      const note = readableNote(noteId, session.userId)!;
      expect(note.title).toBe(PUBLISHED);
      expect(note.updated_at).toBe(publishedAt);
      expect(note.draft_revision).toBeNull();
      expect(note.draft_checksum).toBeNull();
    }
    expect(readableNote(noteId, editor.userId)!.title).toBe(DRAFT);
    expect(readableNote(noteId, owner.userId)!.draft_revision).not.toBeNull();
  });
});

describe("a never-published note in a shared folder", () => {
  test("readers do not see it in any list, folder list, search, or REST list", async () => {
    for (const session of [...readers(), stranger]) {
      expect((await listed(session)).map((item) => item.id)).not.toContain(hiddenId);
      expect((await listed(session, `?folderId=${folderId}`)).map((item) => item.id)).not.toContain(hiddenId);
      expect(JSON.stringify((await api(session, "GET", "/search?q=reorg&scope=all")).body)).not.toContain(hiddenId);
    }
    expect(JSON.stringify((await rest("list_notes")).body)).not.toContain(hiddenId);
  });

  test("opening it is the same 404 as an unknown note, never 409", async () => {
    const unknown = await api(viewer, "GET", `/notes/${crypto.randomUUID()}`);
    expect(unknown.status).toBe(404);
    for (const session of [...readers(), stranger]) {
      const opened = await api(session, "GET", `/notes/${hiddenId}`);
      expect(opened.status).toBe(404);
      expect(opened.body).toEqual(unknown.body);
      expect((await api(session, "GET", `/notes/${hiddenId}/versions`)).status).toBe(404);
      expect((await api(session, "GET", `/notes/${hiddenId}/comment-threads`)).status).toBe(404);
    }
    expect(sharedItem("note", hiddenId, viewer.userId)).toBeNull();
    expect(readableNote(hiddenId, viewer.userId)).toBeNull();
  });

  test("My access does not count a never-published note shared with everyone", async () => {
    const audienceCount = async () => ((await api(viewer, "GET", "/me/access")).body.kinds as Json[]).find((kind) => kind.kind === "note")!.audience as number;
    const before = await audienceCount();
    const id = (await api(owner, "POST", "/notes", {})).body.note.id as string;
    await save(owner, id, "# Everyone draft\n\nNot published.");
    const sheet = await request(`/notes/${id}/access`, {}, owner);
    expect((await request(`/notes/${id}/access`, { method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! }, body: JSON.stringify({ audience: "all_users", groups: [], people: [] }) }, owner)).status).toBe(200);
    try {
      expect(await audienceCount()).toBe(before);
      expect((await listed(viewer)).map((item) => item.id)).not.toContain(id);
    } finally {
      // Other files in a shared run count everyone-shared items; this one goes back to private.
      db.query("UPDATE notes SET visibility = 'private' WHERE id = ?").run(id);
    }
  });

  test("the owner and an editor see it and open its draft", async () => {
    for (const session of editors()) {
      expect((await listed(session, `?folderId=${folderId}`)).find((item) => item.id === hiddenId)?.title).toBe("Secret reorg");
      const opened = await api(session, "GET", `/notes/${hiddenId}`);
      expect(opened.status).toBe(200);
      expect(opened.body.note.markdown).toContain("Not published yet.");
    }
  });

  test("once published, readers see it under its published title", async () => {
    const id = (await api(owner, "POST", "/notes", { folderId })).body.note.id;
    await save(owner, id, "# Later note\n\nDraft.");
    expect((await api(viewer, "GET", `/notes/${id}`)).status).toBe(404);
    await publish(owner, id, "# Later note\n\nPublished now.");
    const opened = await api(viewer, "GET", `/notes/${id}`);
    expect(opened.status).toBe(200);
    expect(opened.body.note.title).toBe("Later note");
    expect((await listed(viewer, `?folderId=${folderId}`)).map((item) => item.id)).toContain(id);
  });
});

describe("the SQL helpers agree with the edit check PUT /draft makes", () => {
  test("editableNotePredicate equals editableNote, and the caller title and time follow it, for every actor", () => {
    const ask = db.query(`SELECT ${editableNotePredicate} AS edits, ${callerNoteTitleSql} AS title, ${callerNoteUpdatedAtSql} AS updated_at FROM notes n WHERE n.id = $noteId`);
    for (const id of [noteId, otherId, hiddenId]) {
      for (const session of [owner, editor, commenter, viewer, viewerRole, stranger]) {
        const got = ask.get({ noteId: id, userId: session.userId }) as { edits: number; title: string; updated_at: string };
        const edits = editableNote(id, session.userId) !== null;
        expect({ id, who: session.email, edits: got.edits === 1 }).toEqual({ id, who: session.email, edits });
        if (!edits && id === noteId) expect([got.title, got.updated_at]).toEqual([PUBLISHED, publishedAt]);
        if (edits) expect(got.title).toBe((db.query("SELECT title FROM notes WHERE id = ?").get(id) as { title: string }).title);
      }
    }
  });
});
