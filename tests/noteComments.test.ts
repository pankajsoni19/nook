import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createUser, db, request, type Session } from "./support/harness";
import { api, contentStatus, uploadAttachment, userWithRole } from "./support/attachments";
import { registeredMigrationIds, registeredMigrations } from "../server/migrations";
import { noteCommentsMigration } from "../server/migrations/165_note_comments";

const { registeredMailTemplate } = await import("../server/mail/registry");
const { resetReactionRateLimit } = await import("../server/reactions/service");
const mail = await import("../server/mail");

/**
 * Threaded comments on notes (docs/plan/NOTE_COMMENTS.md, lane NCOMMENTS, D1430–D1442, T737–T751):
 * the thread routes, the `comment` level for notes and folders, notifications, Bin and purge, Undo,
 * and migration 165.
 */

type Json = Record<string, any>;

async function save(session: Session, noteId: string, markdown: string) {
  const note = (await api(session, "GET", `/notes/${noteId}`)).body.note;
  return api(session, "PUT", `/notes/${noteId}/draft`, { revision: note.draft_revision ?? null, markdown });
}

async function publishedNote(owner: Session, markdown = "# Launch plan\n\nWe ship the launch on Friday.") {
  const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
  const saved = await save(owner, noteId, markdown);
  expect(saved.status).toBe(200);
  expect((await api(owner, "POST", `/notes/${noteId}/publish`, { revision: saved.body.revision })).status).toBe(200);
  return noteId;
}

/** Saves the Access sheet of a note or folder (GET for the ETag, then PUT). */
async function setAccess(owner: Session, kind: "notes" | "folders", id: string, body: Json) {
  const sheet = await request(`/${kind}/${id}/access`, {}, owner);
  expect(sheet.status).toBe(200);
  const response = await request(`/${kind}/${id}/access`, { method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! }, body: JSON.stringify({ people: [], groups: [], ...body }) }, owner);
  const json = await response.json() as Json;
  return { status: response.status, body: json };
}

const share = async (owner: Session, noteId: string, people: Array<{ id: string; level: string }>) => {
  const saved = await setAccess(owner, "notes", noteId, { audience: "selected", people });
  expect(saved.status).toBe(200);
  return saved;
};

const threads = (session: Session, noteId: string) => api(session, "GET", `/notes/${noteId}/comment-threads`);
const start = (session: Session, noteId: string, body: Json) => api(session, "POST", `/notes/${noteId}/comment-threads`, body);
const reply = (session: Session, noteId: string, threadId: string, body: Json) => api(session, "POST", `/notes/${noteId}/comment-threads/${threadId}/replies`, body);
const resolve = (session: Session, noteId: string, threadId: string, resolved: boolean) => api(session, "PATCH", `/notes/${noteId}/comment-threads/${threadId}`, { resolved });

const unreadComments = (userId: string, noteId: string) => db.query("SELECT title, href, topic FROM notifications WHERE user_id = ? AND item_id = ? AND topic IN ('core.comment','core.mention') AND read_at IS NULL ORDER BY created_at")
  .all(userId, noteId) as Array<{ title: string; href: string; topic: string }>;
const markAllRead = () => db.query("UPDATE notifications SET read_at = ? WHERE topic IN ('core.comment','core.mention') AND read_at IS NULL").run(new Date().toISOString());
const recipient = (session: Session) => ({ id: session.userId, email: "x@example.test", displayName: "x", role: "member", tz: "UTC" });

let owner: Session;
let commenter: Session;
let commenter2: Session;
let editor: Session;
let viewer: Session;
let viewerRole: Session;
let stranger: Session;
let noteId: string;

afterAll(() => { mail.setMailTransportForTests(null); });

beforeAll(async () => {
  mail.setMailTransportForTests(async () => ({ id: "msg_1" }));
  owner = await createUser("Nc owner");
  commenter = await createUser("Nc commenter");
  commenter2 = await createUser("Nc second");
  editor = await createUser("Nc editor");
  viewer = await createUser("Nc viewer");
  viewerRole = await userWithRole("Nc viewer role", "viewer");
  stranger = await createUser("Nc stranger");
  noteId = await publishedNote(owner);
  await share(owner, noteId, [
    { id: commenter.userId, level: "comment" }, { id: commenter2.userId, level: "comment" }, { id: editor.userId, level: "edit" },
    { id: viewer.userId, level: "view" }, { id: viewerRole.userId, level: "comment" }
  ]);
});

describe("levels (D1435)", () => {
  test("the Access sheet offers Can comment for notes and folders, for people and for everyone signed in", async () => {
    const sheet = await api(owner, "GET", `/notes/${noteId}/access`);
    expect(sheet.body.levels).toEqual(["view", "comment", "edit"]);
    expect(sheet.body.audienceLevels).toEqual(["view", "comment"]);
    expect(sheet.body.audienceLevel).toBe("view");
    expect(sheet.body.people.find((person: Json) => person.id === commenter.userId).level).toBe("comment");
    const folderId = (db.query("SELECT folder_id FROM notes WHERE id = ?").get(noteId) as { folder_id: string }).folder_id;
    const folder = await api(owner, "GET", `/folders/${folderId}/access`);
    expect(folder.body.levels).toEqual(["view", "comment", "edit"]);
    expect(folder.body.audienceLevels).toEqual(["view", "comment"]);
  });

  test("GET /api/notes/:id says the caller's level and whether they may comment; a viewer-role person is capped at view", async () => {
    const as = async (session: Session) => (await api(session, "GET", `/notes/${noteId}`)).body.note;
    expect(await as(owner)).toMatchObject({ level: "owner", canEdit: true, canComment: true });
    expect(await as(editor)).toMatchObject({ level: "edit", canEdit: true, canComment: true });
    expect(await as(commenter)).toMatchObject({ level: "comment", canEdit: false, canComment: true });
    expect(await as(viewer)).toMatchObject({ level: "view", canEdit: false, canComment: false });
    expect(await as(viewerRole)).toMatchObject({ level: "view", canEdit: false, canComment: false });
  });

  test("everyone signed in at Can comment, and a folder shared at Can comment, let readers comment", async () => {
    const open = await publishedNote(owner, "# Open note\n\nText.");
    const everyone = await setAccess(owner, "notes", open, { audience: "all_users", audienceLevel: "comment" });
    expect(everyone.status).toBe(200);
    expect(everyone.body.audienceLevel).toBe("comment");
    const someone = await createUser("Nc anyone");
    expect((await start(someone, open, { body: "Hello" })).status).toBe(201);
    // A viewer-role person reads but stays at view (O-A3).
    expect((await threads(viewerRole, open)).body.canComment).toBe(false);
    expect((await start(viewerRole, open, { body: "No" })).status).toBe(403);
    // Back to view: the same person reads and may not write.
    expect((await setAccess(owner, "notes", open, { audience: "all_users", audienceLevel: "view" })).status).toBe(200);
    expect((await start(someone, open, { body: "Again" })).status).toBe(403);
    expect((await threads(someone, open)).status).toBe(200);
    // An audience level the kind does not offer is refused.
    expect((await setAccess(owner, "notes", open, { audience: "all_users", audienceLevel: "edit" })).body.code).toBe("LEVEL_NOT_OFFERED");

    // A folder at Can comment: its inheriting notes take the level.
    const folder = await api(owner, "POST", "/folders", { name: "Reviews" });
    expect(folder.status).toBe(201);
    const folderId = folder.body.folder.id as string;
    const inFolder = await publishedNote(owner, "# Folder note\n\nBody.");
    expect((await api(owner, "PATCH", `/notes/${inFolder}`, { folderId })).status).toBe(200);
    const reviewer = await createUser("Nc reviewer");
    expect((await setAccess(owner, "folders", folderId, { audience: "selected", people: [{ id: reviewer.userId, level: "comment" }] })).status).toBe(200);
    expect((await api(reviewer, "GET", `/notes/${inFolder}`)).body.note).toMatchObject({ level: "comment", canComment: true, canEdit: false });
    expect((await start(reviewer, inFolder, { body: "Looks good" })).status).toBe(201);
    expect((await setAccess(owner, "folders", folderId, { audience: "all_users", audienceLevel: "comment" })).body.audienceLevel).toBe("comment");
    const member = await createUser("Nc member");
    expect((await api(member, "GET", `/notes/${inFolder}`)).body.note).toMatchObject({ level: "comment", canComment: true });
  });
});

describe("T737 and T751: one 404 for everyone who cannot read", () => {
  test("T737: every thread route answers a stranger, an unknown note, and a malformed id with the same 404", async () => {
    const thread = (await start(commenter, noteId, { body: "For T737" })).body.thread;
    const unknown = crypto.randomUUID();
    for (const [session, id] of [[stranger, noteId], [owner, unknown], [owner, "not-a-uuid"]] as const) {
      const results = [
        await threads(session, id),
        await api(session, "GET", `/notes/${id}/comment-threads/${thread.id}`),
        await start(session, id, { body: "x" }),
        await reply(session, id, thread.id, { body: "x" }),
        await resolve(session, id, thread.id, true),
        await api(session, "GET", `/notes/${id}/comment-threads/summary`),
        await api(session, "POST", `/notes/${id}/comment-threads/read`)
      ];
      for (const result of results) expect([result.status, result.body.code]).toEqual([404, "NOT_FOUND"]);
    }
  });

  test("T751: summary and read 404 for non-readers; for readers they count open threads and unread comments by others", async () => {
    const fresh = await publishedNote(owner, "# Counts\n\nBody.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }]);
    expect((await api(stranger, "GET", `/notes/${fresh}/comment-threads/summary`)).status).toBe(404);
    expect((await api(stranger, "POST", `/notes/${fresh}/comment-threads/read`)).status).toBe(404);
    const first = (await start(commenter, fresh, { body: "One" })).body.thread;
    await start(commenter, fresh, { body: "Two" });
    await reply(owner, fresh, first.id, { body: "Owner reply" });
    expect((await api(owner, "GET", `/notes/${fresh}/comment-threads/summary`)).body).toEqual({ open: 2, unread: 2 });
    expect((await api(commenter, "GET", `/notes/${fresh}/comment-threads/summary`)).body).toEqual({ open: 2, unread: 1 });
    const read = await api(owner, "POST", `/notes/${fresh}/comment-threads/read`);
    expect(typeof read.body.lastReadAt).toBe("string");
    expect((await threads(owner, fresh)).body.lastReadAt).toBe(read.body.lastReadAt);
    expect((await api(owner, "GET", `/notes/${fresh}/comment-threads/summary`)).body).toEqual({ open: 2, unread: 0 });
    expect((await resolve(owner, fresh, first.id, true)).status).toBe(200);
    expect((await api(owner, "GET", `/notes/${fresh}/comment-threads/summary`)).body.open).toBe(1);
  });
});

describe("T738 and T745: a viewer reads, a commenter only comments", () => {
  test("T738: a viewer (level view, or a viewer role) reads threads but cannot start, reply, resolve, react, or attach", async () => {
    resetReactionRateLimit();
    const thread = (await start(commenter, noteId, { body: "For T738", anchor: { quote: "the launch" } })).body.thread;
    for (const session of [viewer, viewerRole]) {
      const listed = await threads(session, noteId);
      expect(listed.status).toBe(200);
      expect(listed.body.canComment).toBe(false);
      expect(listed.body.threads.some((item: Json) => item.id === thread.id)).toBe(true);
      // A viewer role meets the role write gate first (ROLE_READ_ONLY); a view level the service's checks.
      const refused = session.userId === viewerRole.userId ? ["ROLE_READ_ONLY", "ROLE_READ_ONLY"] : ["READ_ONLY", "NOT_ALLOWED"];
      expect((await start(session, noteId, { body: "x" })).body.code).toBe(refused[0]);
      expect((await reply(session, noteId, thread.id, { body: "x" })).body.code).toBe(refused[0]);
      expect((await resolve(session, noteId, thread.id, true)).body.code).toBe(refused[1]);
      expect((await api(session, "PUT", `/reactions/item_comment/${thread.id}/thumbs_up`)).status).toBe(403);
      expect((await api(session, "POST", `/items/note/${noteId}/comments`, { body: "generic" })).status).toBe(403);
      const file = await uploadAttachment(session.userId === viewerRole.userId ? commenter : session, "v.txt", "v", "item_comment");
      if (session.userId !== viewerRole.userId) expect((await start(session, noteId, { attachmentIds: [file] })).status).toBe(403);
      expect((await api(session, "POST", `/attachments/item_comment/${thread.id}`, { documentId: file })).status).toBe(403);
      expect((await api(session, "GET", `/notes/${noteId}/comment-threads/summary`)).status).toBe(200);
      expect((await api(session, "POST", `/notes/${noteId}/comment-threads/read`)).status).toBe(200);
    }
    // A commenter reacts.
    expect((await api(commenter2, "PUT", `/reactions/item_comment/${thread.id}/thumbs_up`)).status).toBe(200);
  });

  test("T745: a commenter cannot save the draft, publish, see the draft, open the Access sheet, or restore a version", async () => {
    await save(owner, noteId, "# Launch plan\n\nWe ship the launch on Friday.\n\nDRAFT ONLY SECRET");
    const asCommenter = (await api(commenter, "GET", `/notes/${noteId}`)).body.note;
    expect(asCommenter.markdown).not.toContain("DRAFT ONLY SECRET");
    // A commenter is not told a draft exists (TODO L131): the content served is the published version.
    expect(asCommenter.hasDraft).toBe(false);
    expect(asCommenter.draft_revision).toBeNull();
    expect(asCommenter.canEdit).toBe(false);
    expect((await api(commenter, "PUT", `/notes/${noteId}/draft`, { revision: asCommenter.draft_revision, markdown: "hijack" })).status).toBe(404);
    const ownersRevision = (await api(owner, "GET", `/notes/${noteId}`)).body.note.draft_revision;
    expect((await api(commenter, "POST", `/notes/${noteId}/publish`, { revision: ownersRevision })).status).toBe(404);
    expect((await api(commenter, "GET", `/notes/${noteId}/access`)).body.code).toBe("OWNER_ONLY");
    expect((await api(commenter, "POST", `/notes/${noteId}/versions/1/restore`, {})).status).toBe(404);
    // Version history: exactly what a viewer sees.
    expect((await api(commenter, "GET", `/notes/${noteId}/versions`)).body).toEqual((await api(viewer, "GET", `/notes/${noteId}/versions`)).body);
    // The editor still sees the draft.
    expect((await api(editor, "GET", `/notes/${noteId}`)).body.note.markdown).toContain("DRAFT ONLY SECRET");
  });
});

describe("T739 and T740: threads of other notes, and who resolves or deletes", () => {
  test("T739: a thread id of another note (or a reply's id) is 404 under a note the caller can read", async () => {
    const other = await publishedNote(owner, "# Other\n\nText.");
    await share(owner, other, [{ id: commenter.userId, level: "comment" }]);
    const foreign = (await start(commenter, other, { body: "Elsewhere" })).body.thread;
    const here = (await start(commenter, noteId, { body: "Here" })).body.thread;
    const answer = (await reply(owner, noteId, here.id, { body: "A reply" })).body.thread.replies[0];
    for (const threadId of [foreign.id, answer.id, crypto.randomUUID()]) {
      expect((await reply(commenter, noteId, threadId, { body: "x" })).status).toBe(404);
      expect((await resolve(owner, noteId, threadId, true)).status).toBe(404);
      expect((await api(owner, "GET", `/notes/${noteId}/comment-threads/${threadId}`)).status).toBe(404);
    }
  });

  test("T740: a commenter cannot resolve another's thread or delete another's comment; the author, an editor, and the owner resolve; the owner deletes", async () => {
    const thread = (await start(commenter, noteId, { body: "Please fix" })).body.thread;
    expect(thread.canResolve).toBe(true);
    const asSecond = await resolve(commenter2, noteId, thread.id, true);
    expect([asSecond.status, asSecond.body.code]).toEqual([403, "NOT_ALLOWED"]);
    expect((await threads(commenter2, noteId)).body.threads.find((item: Json) => item.id === thread.id).canResolve).toBe(false);
    const byAuthor = await resolve(commenter, noteId, thread.id, true);
    expect(byAuthor.body.thread).toMatchObject({ resolved: true, resolvedByName: "Nc commenter" });
    expect((await resolve(editor, noteId, thread.id, false)).body.thread.resolved).toBe(false);
    expect((await resolve(owner, noteId, thread.id, true)).body.thread).toMatchObject({ resolved: true, resolvedByName: "Nc owner" });
    expect((await threads(editor, noteId)).body.canResolveAny).toBe(true);
    expect((await threads(commenter, noteId)).body.canResolveAny).toBe(false);
    // Deleting: another commenter and an editor cannot; the author or the owner can.
    expect((await api(commenter2, "DELETE", `/items/note/${noteId}/comments/${thread.id}`)).status).toBe(403);
    expect((await api(editor, "DELETE", `/items/note/${noteId}/comments/${thread.id}`)).status).toBe(403);
    expect((await api(owner, "DELETE", `/items/note/${noteId}/comments/${thread.id}`)).status).toBe(200);
    const mine = (await start(commenter2, noteId, { body: "Mine" })).body.thread;
    expect((await api(commenter2, "DELETE", `/items/note/${noteId}/comments/${mine.id}`)).status).toBe(200);
  });

  test("D1437: a reply reopens a resolved thread, through the thread route or the generic one", async () => {
    const thread = (await start(commenter, noteId, { body: "Reopen me" })).body.thread;
    await resolve(owner, noteId, thread.id, true);
    const replied = await reply(commenter2, noteId, thread.id, { body: "Not done yet" });
    expect(replied.status).toBe(201);
    expect(replied.body.thread).toMatchObject({ resolved: false, resolvedAt: null, resolvedByName: null });
    expect(replied.body.thread.replies.map((item: Json) => item.body)).toEqual(["Not done yet"]);
    await resolve(owner, noteId, thread.id, true);
    expect((await api(commenter2, "POST", `/items/note/${noteId}/comments`, { body: "Generic", parentId: thread.id })).status).toBe(201);
    expect((await api(owner, "GET", `/notes/${noteId}/comment-threads/${thread.id}`)).body.thread.resolved).toBe(false);
  });

  test("a deleted root with live replies keeps its thread; a reply still lands in it", async () => {
    const thread = (await start(commenter, noteId, { body: "Root to delete", anchor: { quote: "Friday" } })).body.thread;
    await reply(commenter2, noteId, thread.id, { body: "Child" });
    expect((await api(commenter, "DELETE", `/items/note/${noteId}/comments/${thread.id}`)).status).toBe(200);
    const kept = (await api(owner, "GET", `/notes/${noteId}/comment-threads/${thread.id}`)).body.thread;
    expect(kept.root).toMatchObject({ deleted: true, body: "" });
    expect(kept.anchor.quote).toBe("Friday");
    const answered = await reply(owner, noteId, thread.id, { body: "Still here" });
    expect(answered.status).toBe(201);
    expect(answered.body.thread.replies.map((item: Json) => item.body)).toEqual(["Child", "Still here"]);
  });
});

describe("anchors and the listing", () => {
  test("a thread stores its quote normalized with context; an empty quote is refused; threads list oldest first", async () => {
    const fresh = await publishedNote(owner, "# A\n\nBody.");
    const anchored = await start(owner, fresh, { body: "On the quote", anchor: { quote: "  ship \n the   launch ", prefix: "We ", suffix: " on Friday." } });
    expect(anchored.status).toBe(201);
    expect(anchored.body.thread.anchor).toEqual({ quote: "ship the launch", prefix: "We ", suffix: " on Friday." });
    expect((await start(owner, fresh, { body: "x", anchor: { quote: " \n " } })).body.code).toBe("INVALID");
    const whole = await start(owner, fresh, { body: "On the whole note" });
    expect(whole.body.thread.anchor).toBeNull();
    // A root written through the generic route is an open, unanchored thread.
    await api(owner, "POST", `/items/note/${fresh}/comments`, { body: "Generic root" });
    const listed = (await threads(owner, fresh)).body;
    expect(listed.threads.map((item: Json) => item.root.body)).toEqual(["On the quote", "On the whole note", "Generic root"]);
    expect(listed.threads[2]).toMatchObject({ anchor: null, resolved: false });
    expect(listed).toMatchObject({ canComment: true, canResolveAny: true, lastReadAt: null });
    // The generic thread resolves too (its side row is made on demand).
    expect((await resolve(owner, fresh, listed.threads[2].id, true)).body.thread.resolved).toBe(true);
  });

  test("T749: bodies and quotes are stored and returned as plain text, never turned into HTML", async () => {
    const markup = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
    const posted = await start(owner, noteId, { body: markup, anchor: { quote: markup } });
    expect(posted.status).toBe(201);
    const response = await request(`/notes/${noteId}/comment-threads/${posted.body.thread.id}`, {}, owner);
    expect(response.headers.get("content-type")).toContain("application/json");
    const thread = (await response.json() as Json).thread;
    expect(thread.root.body).toBe(markup);
    expect(thread.anchor.quote).toBe(markup);
  });
});

describe("T741, T742, T748: notifications", () => {
  test("T748: a new thread tells the owner only; a reply tells the owner and the participants; a mention once as a mention; never the writer", async () => {
    const fresh = await publishedNote(owner, "# Fan-out\n\nBody.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }, { id: commenter2.userId, level: "comment" }, { id: editor.userId, level: "edit" }, { id: viewer.userId, level: "view" }]);
    markAllRead();
    const thread = (await start(commenter, fresh, { body: "Secret words in the body", anchor: { quote: "Body" } })).body.thread;
    expect(unreadComments(owner.userId, fresh)).toEqual([{ title: "Nc commenter commented on a note", href: expect.stringContaining(`?thread=${thread.id}`), topic: "core.comment" }]);
    for (const other of [commenter, commenter2, editor, viewer]) expect(unreadComments(other.userId, fresh)).toEqual([]);
    markAllRead();
    await reply(commenter2, fresh, thread.id, { body: "A participant replies" });
    expect(unreadComments(commenter.userId, fresh).map((row) => row.title)).toEqual(["Nc second replied to your comment on a note"]);
    expect(unreadComments(owner.userId, fresh).map((row) => row.title)).toEqual(["Nc second commented on a note"]);
    expect(unreadComments(commenter2.userId, fresh)).toEqual([]);
    expect(unreadComments(editor.userId, fresh)).toEqual([]);
    markAllRead();
    // The owner replies and mentions the editor: the root's author hears a reply, the other participant a comment, the editor one mention.
    await reply(owner, fresh, thread.id, { body: `Over to @[Nc editor](user:${editor.userId})` });
    expect(unreadComments(commenter.userId, fresh).map((row) => row.title)).toEqual(["Nc owner replied to your comment on a note"]);
    expect(unreadComments(commenter2.userId, fresh).map((row) => row.title)).toEqual(["Nc owner commented on a note"]);
    expect(unreadComments(editor.userId, fresh)).toEqual([{ title: "Nc owner mentioned you on a note", href: expect.stringContaining(`?thread=${thread.id}`), topic: "core.mention" }]);
    expect(unreadComments(owner.userId, fresh)).toEqual([]);
    markAllRead();
    // Resolving and reopening notify no one.
    await resolve(owner, fresh, thread.id, true);
    await resolve(commenter, fresh, thread.id, false);
    for (const other of [owner, commenter, commenter2, editor]) expect(unreadComments(other.userId, fresh)).toEqual([]);
  });

  test("T741: titles, mail payloads, and audit details carry names and ids, never the comment text or the quote", async () => {
    const fresh = await publishedNote(owner, "# Leak\n\nThe confidential merger plan.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }]);
    const thread = (await start(commenter, fresh, { body: "Top secret remark", anchor: { quote: "confidential merger" } })).body.thread;
    await reply(owner, fresh, thread.id, { body: "Equally secret answer" });
    await resolve(owner, fresh, thread.id, true);
    const titles = db.query("SELECT title, body FROM notifications WHERE item_id = ?").all(fresh) as Array<{ title: string; body: string | null }>;
    expect(titles.length).toBeGreaterThan(0);
    const mails = db.query("SELECT user_id, payload FROM mail_outbox WHERE user_id IN (?, ?) AND template = 'core.comment'").all(owner.userId, commenter.userId) as Array<{ user_id: string; payload: string }>;
    expect(mails.length).toBeGreaterThan(0);
    const audits = db.query("SELECT metadata_json FROM audit_log WHERE note_id = ? OR metadata_json LIKE ?").all(fresh, `%${fresh}%`) as Array<{ metadata_json: string | null }>;
    expect(audits.some((row) => row.metadata_json?.includes("comment_thread") || row.metadata_json?.includes(thread.id))).toBe(true);
    for (const text of [...titles.map((row) => `${row.title} ${row.body ?? ""}`), ...mails.map((row) => row.payload), ...audits.map((row) => row.metadata_json ?? "")]) {
      for (const secret of ["secret", "confidential", "merger"]) expect(text.toLowerCase()).not.toContain(secret);
    }
    // The mail as sent: names, the note's title, and a link to the thread.
    const template = registeredMailTemplate("core.comment")!;
    const payload = JSON.parse(mails.find((row) => row.user_id === owner.userId && row.payload.includes(thread.id))!.payload);
    const resolved = template.resolve!(payload, recipient(owner), Date.now()) as Json;
    expect(resolved.data.comments[0]).toMatchObject({ actor: "Nc commenter", title: "Leak", kindLabel: "Note" });
    expect(resolved.data.comments[0].href).toContain(`?thread=${thread.id}`);
    const rendered = JSON.stringify(template.render(resolved.data, { instanceName: "Nook" } as never));
    for (const secret of ["Top secret", "confidential", "Equally secret"]) expect(rendered).not.toContain(secret);
  });

  test("T742: someone who lost access gets no bell and their queued mail resolves to nothing", async () => {
    const fresh = await publishedNote(owner, "# Access\n\nBody.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }, { id: commenter2.userId, level: "comment" }]);
    const thread = (await start(commenter, fresh, { body: "Before I go" })).body.thread;
    await reply(commenter2, fresh, thread.id, { body: "Joining" });
    await share(owner, fresh, [{ id: commenter2.userId, level: "comment" }]);
    markAllRead();
    const answer = await reply(owner, fresh, thread.id, { body: "After" });
    expect(answer.status).toBe(201);
    expect(unreadComments(commenter.userId, fresh)).toEqual([]);
    expect(unreadComments(commenter2.userId, fresh).map((row) => row.title)).toEqual(["Nc owner commented on a note"]);
    const template = registeredMailTemplate("core.comment")!;
    const payload = { comments: [{ kind: "note", id: fresh, commentId: answer.body.thread.replies.at(-1).id, actorId: owner.userId, reply: true, thread: thread.id }] };
    expect(template.resolve!(payload, recipient(commenter), Date.now())).toEqual({ skip: "access_lost" });
    expect(template.resolve!(payload, recipient(stranger), Date.now())).toEqual({ skip: "access_lost" });
    expect((template.resolve!(payload, recipient(commenter2), Date.now()) as Json).data.comments[0].href).toContain(`?thread=${thread.id}`);
  });
});

describe("T743 and T747: Bin, purge, and Undo", () => {
  test("T747: deleting a root without replies, then Undo, brings back the comment, its anchor and resolved state, reactions, and files", async () => {
    resetReactionRateLimit();
    const fresh = await publishedNote(owner, "# Undo\n\nKeep this sentence.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }]);
    const file = await uploadAttachment(commenter, "proof.txt", "proof", "item_comment");
    const thread = (await start(commenter, fresh, { body: "Undo me", attachmentIds: [file], anchor: { quote: "this sentence", prefix: "Keep ", suffix: "." } })).body.thread;
    await resolve(owner, fresh, thread.id, true);
    expect((await api(owner, "PUT", `/reactions/item_comment/${thread.id}/heart`)).status).toBe(200);
    const removed = await api(commenter, "DELETE", `/items/note/${fresh}/comments/${thread.id}`);
    expect(removed.status).toBe(200);
    expect(db.query("SELECT 1 FROM note_comment_threads WHERE comment_id = ?").get(thread.id)).toBeNull();
    expect((await api(owner, "GET", `/notes/${fresh}/comment-threads/${thread.id}`)).status).toBe(404);
    expect(await contentStatus(owner, file)).toBe(404);
    expect((await api(commenter, "POST", `/undo/${removed.body.undoTicket}`)).status).toBe(200);
    const back = (await api(owner, "GET", `/notes/${fresh}/comment-threads/${thread.id}`)).body.thread;
    expect(back).toMatchObject({ anchor: { quote: "this sentence", prefix: "Keep ", suffix: "." }, resolved: true, resolvedByName: "Nc owner" });
    expect(back.root.body).toBe("Undo me");
    expect(back.root.reactions[0]).toMatchObject({ emoji: "heart", count: 1 });
    expect(back.root.attachments.map((item: Json) => item.documentId)).toEqual([file]);
    expect(await contentStatus(owner, file)).toBe(200);
  });

  test("T743: a binned note's threads 404 and come back on restore; a purge removes comments, reactions, file links, thread and read rows", async () => {
    resetReactionRateLimit();
    const fresh = await publishedNote(owner, "# Bin\n\nBody text.");
    await share(owner, fresh, [{ id: commenter.userId, level: "comment" }]);
    const file = await uploadAttachment(commenter, "bin.txt", "bin", "item_comment");
    const thread = (await start(commenter, fresh, { body: "Binned?", attachmentIds: [file], anchor: { quote: "Body" } })).body.thread;
    await reply(owner, fresh, thread.id, { body: "Reply" });
    await api(owner, "PUT", `/reactions/item_comment/${thread.id}/heart`);
    await api(owner, "POST", `/notes/${fresh}/comment-threads/read`);
    expect((await api(owner, "DELETE", `/notes/${fresh}`)).status).toBe(200);
    for (const session of [owner, commenter]) {
      expect((await threads(session, fresh)).status).toBe(404);
      expect((await api(session, "GET", `/notes/${fresh}/comment-threads/summary`)).status).toBe(404);
      expect((await reply(session, fresh, thread.id, { body: "x" })).status).toBe(404);
    }
    expect((await api(owner, "POST", `/bin/note/${fresh}/restore`, {})).status).toBe(200);
    const restored = (await threads(commenter, fresh)).body.threads;
    expect(restored.map((item: Json) => [item.id, item.replies.length])).toEqual([[thread.id, 1]]);
    // Bin again and purge: every row goes.
    expect((await api(owner, "DELETE", `/notes/${fresh}`)).status).toBe(200);
    const purged = await api(owner, "DELETE", `/bin/note/${fresh}`);
    expect([200, 202]).toContain(purged.status);
    const count = (sql: string, ...params: string[]) => (db.query(sql).get(...params) as { n: number }).n;
    const commentIds = [thread.id, ...restored[0].replies.map((item: Json) => item.id)];
    expect(count("SELECT COUNT(*) AS n FROM item_comments WHERE item_kind = 'note' AND item_id = ?", fresh)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM item_activity WHERE item_kind = 'note' AND item_id = ?", fresh)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM note_comment_threads WHERE note_id = ?", fresh)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM note_comment_reads WHERE note_id = ?", fresh)).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM reactions WHERE target_kind = 'item_comment' AND target_id IN (SELECT value FROM json_each(?))", JSON.stringify(commentIds))).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'item_comment' AND host_id IN (SELECT value FROM json_each(?))", JSON.stringify(commentIds))).toBe(0);
  });
});

describe("T744: migration 165", () => {
  const at = "2026-12-01T00:00:00.000Z";

  function before165() {
    const memory = new Database(":memory:", { strict: true });
    memory.exec("PRAGMA foreign_keys = ON");
    memory.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    for (const migration of registeredMigrations.filter((item) => item.id < 165)) {
      memory.transaction(() => {
        migration.up(memory);
        memory.query("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(migration.id, migration.name, at);
      })();
    }
    for (const id of ["u1", "u2", "u3"]) memory.query("INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, 'x', ?)").run(id, `${id}@example.test`, id, at);
    memory.query("INSERT INTO folders (id, owner_id, name, created_at, updated_at, visibility) VALUES ('f1', 'u1', 'Team', ?, ?, 'selected')").run(at, at);
    memory.query("INSERT INTO folders (id, owner_id, name, created_at, updated_at, system_kind) VALUES ('fs', 'u1', 'Attachments', ?, ?, 'attachments')").run(at, at);
    memory.query("INSERT INTO notes (id, owner_id, folder_id, title, visibility, sharing_override, created_at, updated_at) VALUES ('n1', 'u1', 'f1', 'Plan', 'selected', 1, ?, ?)").run(at, at);
    memory.query("INSERT INTO note_shares (note_id, user_id, created_at, level) VALUES ('n1', 'u2', ?, 'view'), ('n1', 'u3', ?, 'edit')").run(at, at);
    memory.query("INSERT INTO folder_shares (folder_id, user_id, created_at, level) VALUES ('f1', 'u2', ?, 'edit'), ('f1', 'u3', ?, 'view')").run(at, at);
    return memory;
  }

  const schema = (memory: Database, table: string) => (memory.query("SELECT type, name FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') ORDER BY name").all(table) as Array<{ type: string; name: string }>).map((row) => `${row.type}:${row.name}`);

  test("T744: is registered after 160", () => {
    expect(registeredMigrationIds).toContain(165);
    expect(registeredMigrationIds.indexOf(165)).toBe(registeredMigrationIds.indexOf(160) + 1);
  });

  test("T744: existing view and edit shares, indexes, triggers, and the grants view survive; comment is accepted after, other words refused; re-running changes nothing", () => {
    const memory = before165();
    const indexesBefore = { notes: schema(memory, "note_shares"), folders: schema(memory, "folder_shares") };
    const grantsBefore = memory.query("SELECT kind, resource_id, user_id, level FROM access_grants_v WHERE kind IN ('note','folder') ORDER BY kind, resource_id, user_id").all();
    expect(() => memory.query("INSERT INTO note_shares (note_id, user_id, created_at, level) VALUES ('n1', 'u1', ?, 'comment')").run(at)).toThrow();
    memory.transaction(() => noteCommentsMigration.up(memory))();
    expect(schema(memory, "note_shares")).toEqual(indexesBefore.notes);
    expect(schema(memory, "folder_shares")).toEqual(indexesBefore.folders);
    expect(indexesBefore.folders).toContain("trigger:folder_shares_no_system");
    expect(memory.query("SELECT kind, resource_id, user_id, level FROM access_grants_v WHERE kind IN ('note','folder') ORDER BY kind, resource_id, user_id").all()).toEqual(grantsBefore);
    expect(memory.query("SELECT note_id, user_id, level FROM note_shares ORDER BY user_id").all()).toEqual([{ note_id: "n1", user_id: "u2", level: "view" }, { note_id: "n1", user_id: "u3", level: "edit" }]);
    // comment is accepted; other words are refused; the system-folder trigger still guards.
    memory.query("UPDATE note_shares SET level = 'comment' WHERE user_id = 'u2'").run();
    memory.query("UPDATE folder_shares SET level = 'comment' WHERE user_id = 'u3'").run();
    expect(() => memory.query("UPDATE note_shares SET level = 'manage' WHERE user_id = 'u2'").run()).toThrow();
    expect(() => memory.query("UPDATE folder_shares SET level = 'owner' WHERE user_id = 'u2'").run()).toThrow();
    expect(() => memory.query("INSERT INTO folder_shares (folder_id, user_id, created_at, level) VALUES ('fs', 'u2', ?, 'view')").run(at)).toThrow(/SYSTEM_FOLDER/);
    // The audience levels: view by default, comment allowed, nothing else.
    expect(memory.query("SELECT share_role FROM notes WHERE id = 'n1'").get()).toEqual({ share_role: "view" });
    expect(memory.query("SELECT share_role FROM folders WHERE id = 'f1'").get()).toEqual({ share_role: "view" });
    memory.query("UPDATE notes SET share_role = 'comment' WHERE id = 'n1'").run();
    expect(() => memory.query("UPDATE folders SET share_role = 'edit' WHERE id = 'f1'").run()).toThrow();
    // Re-running changes nothing.
    const snapshot = memory.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    memory.transaction(() => noteCommentsMigration.up(memory))();
    expect(memory.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()).toEqual(snapshot);
    expect(memory.query("SELECT level FROM note_shares WHERE user_id = 'u2'").get()).toEqual({ level: "comment" });
    // The purge trigger: a deleted note takes its comments, activity, threads, and read rows.
    memory.query("INSERT INTO item_comments (id, item_kind, item_id, author_id, body_md, created_at, updated_at) VALUES (?, 'note', 'n1', 'u2', 'Hi', ?, ?)").run("00000000-0000-4000-8000-000000000001", at, at);
    memory.query("INSERT INTO note_comment_threads (comment_id, note_id, anchor_quote) VALUES (?, 'n1', 'Plan')").run("00000000-0000-4000-8000-000000000001");
    memory.query("INSERT INTO note_comment_reads (note_id, user_id, read_at) VALUES ('n1', 'u2', ?)").run(at);
    expect(() => memory.query("INSERT INTO note_comment_threads (comment_id, note_id, anchor_quote) VALUES (?, 'n1', '')").run("00000000-0000-4000-8000-000000000001")).toThrow();
    memory.query("DELETE FROM notes WHERE id = 'n1'").run();
    for (const table of ["item_comments", "note_comment_threads", "note_comment_reads"]) expect(memory.query(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  });
});
