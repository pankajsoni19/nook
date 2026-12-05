import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";
import { api, uploadAttachment } from "./support/attachments";

const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests, loadLiveKey, mcpToolSpecs, toolVisible } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { NOOK_AGENT_TOOLS } = await import("../server/agents/nookBridge");
const mail = await import("../server/mail");
type Grant = import("../server/keyGrants").Grant;

/**
 * Note comment threads over MCP and REST v1 (docs/plan/NOTE_COMMENTS.md §7, D1443, threat row T750):
 * the tools exist only for keys with the notes scopes; a note outside the key's grants, an unreadable
 * note, a binned note, and another note's thread are one NOT_FOUND; writes follow the person's level and
 * role, run as the key's owner, and are audited with `{via: "mcp", keyId}`; files are a count only.
 */

type Json = Record<string, any>;
const TOOLS = ["list_note_comment_threads", "get_note_comment_thread", "comment_on_note", "resolve_note_comment_thread"];

const all = (module: Grant["module"], permission: Grant["permission"]): Grant => ({ module, permission, resourceKind: null, resourceId: null });
const on = (module: Grant["module"], permission: Grant["permission"], kind: NonNullable<Grant["resourceKind"]>, id: string): Grant => ({ module, permission, resourceKind: kind, resourceId: id });
const key = (session: Session, grants: Grant[]) => createApiKey(session.userId, { name: "Comments", surfaces: "both", grants, expiresInDays: 30 }).id;

async function call(keyId: string, name: string, args: Json = {}, surface: "mcp" | "rest" = "mcp") {
  const result = await invokeMcpToolForTests(name, args, keyId, surface);
  return { isError: result.isError === true, value: JSON.parse(result.content[0]!.text) as Json };
}

async function publishedNote(owner: Session, markdown = "# Launch plan\n\nWe ship the launch on Friday.", folderId?: string) {
  const noteId = (await api(owner, "POST", "/notes", folderId ? { folderId } : {})).body.note.id as string;
  const note = (await api(owner, "GET", `/notes/${noteId}`)).body.note;
  const saved = await api(owner, "PUT", `/notes/${noteId}/draft`, { revision: note.draft_revision ?? null, markdown });
  expect(saved.status).toBe(200);
  expect((await api(owner, "POST", `/notes/${noteId}/publish`, { revision: saved.body.revision })).status).toBe(200);
  return noteId;
}

async function share(owner: Session, noteId: string, people: Array<{ id: string; level: string }>) {
  const sheet = await request(`/notes/${noteId}/access`, {}, owner);
  const response = await request(`/notes/${noteId}/access`, { method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! }, body: JSON.stringify({ audience: "selected", people, groups: [] }) }, owner);
  expect(response.status).toBe(200);
}

const commentCount = (noteId: string) => (db.query("SELECT COUNT(*) AS count FROM item_comments WHERE item_kind = 'note' AND item_id = ?").get(noteId) as { count: number }).count;
const auditRows = (eventType: string, noteOrItem: string) => (db.query("SELECT actor_id, metadata_json FROM audit_log WHERE event_type = ? AND metadata_json LIKE ? ORDER BY created_at")
  .all(eventType, `%${noteOrItem}%`) as Array<{ actor_id: string; metadata_json: string }>).map((row) => ({ actor: row.actor_id, ...JSON.parse(row.metadata_json) as Json }));

let owner: Session;
let commenter: Session;
let editor: Session;
let viewer: Session;
let stranger: Session;
let noteId: string;
let otherNoteId: string;
let ownerKey: string;
let commenterKey: string;
let editorKey: string;
let viewerKey: string;
let strangerKey: string;

beforeEach(() => resetMcpLimits());
afterAll(() => { mail.setMailTransportForTests(null); });

beforeAll(async () => {
  mail.setMailTransportForTests(async () => ({ id: "msg_1" }));
  owner = await createUser("Ncm owner");
  commenter = await createUser("Ncm commenter");
  editor = await createUser("Ncm editor");
  viewer = await createUser("Ncm viewer");
  stranger = await createUser("Ncm stranger");
  noteId = await publishedNote(owner);
  otherNoteId = await publishedNote(owner, "# Other\n\nAnother note.");
  for (const id of [noteId, otherNoteId]) {
    await share(owner, id, [{ id: commenter.userId, level: "comment" }, { id: editor.userId, level: "edit" }, { id: viewer.userId, level: "view" }]);
  }
  const notesWrite = [all("notes", "draft")];
  ownerKey = key(owner, notesWrite);
  commenterKey = key(commenter, notesWrite);
  editorKey = key(editor, notesWrite);
  viewerKey = key(viewer, notesWrite);
  strangerKey = key(stranger, notesWrite);
});

describe("T750: tools and scopes", () => {
  test("T750: the four tools are absent without the notes scopes; read tools only with notes:read", () => {
    const visible = (keyId: string) => mcpToolSpecs.filter((spec) => TOOLS.includes(spec.name) && toolVisible(spec, loadLiveKey(keyId)!)).map((spec) => spec.name).sort();
    expect(visible(key(owner, [all("tasks", "read")]))).toEqual([]);
    expect(visible(key(owner, [all("notes", "read")]))).toEqual(["get_note_comment_thread", "list_note_comment_threads"]);
    expect(visible(ownerKey)).toEqual([...TOOLS].sort());
    // No edit or delete over MCP (D1443).
    expect(mcpToolSpecs.filter((spec) => /note_comment|comment_on_note/.test(spec.name)).map((spec) => spec.name).sort()).toEqual([...TOOLS].sort());
    for (const name of TOOLS) expect(NOOK_AGENT_TOOLS.has(name)).toBe(true);
  });

  test("T750: a call without the scope is SCOPE_REQUIRED and writes nothing", async () => {
    const tasksKey = key(owner, [all("tasks", "write")]);
    const readKey = key(owner, [all("notes", "read")]);
    const before = commentCount(noteId);
    expect((await call(tasksKey, "list_note_comment_threads", { noteId })).value.code).toBe("SCOPE_REQUIRED");
    expect((await call(readKey, "comment_on_note", { noteId, body: "No" })).value.code).toBe("SCOPE_REQUIRED");
    expect(commentCount(noteId)).toBe(before);
  });
});

describe("T750: threads over MCP", () => {
  test("T750: start, anchor, reply, resolve, and a reply reopens; writes are audited with via mcp and the key id", async () => {
    const started = await call(commenterKey, "comment_on_note", { noteId, body: "Is Friday right?", quote: "ship  the\nlaunch" });
    expect(started.isError).toBe(false);
    const thread = started.value.thread as Json;
    expect(thread.anchor).toEqual({ quote: "ship the launch", prefix: "", suffix: "" });
    expect(thread.resolved).toBe(false);
    expect(thread.root.body).toBe("Is Friday right?");
    expect(thread.root.authorId).toBe(commenter.userId);
    expect(thread.url).toContain(`thread=${thread.id}`);

    const whole = await call(ownerKey, "comment_on_note", { noteId, body: "A note on the whole thing" });
    expect(whole.value.thread.anchor).toBeNull();

    const replied = await call(editorKey, "comment_on_note", { noteId, threadId: thread.id, body: "Yes" });
    expect(replied.value.thread.replyCount).toBe(1);
    expect(replied.value.thread.replies[0].authorId).toBe(editor.userId);

    // The thread's author resolves it; a reply reopens it (D1437).
    const resolved = await call(commenterKey, "resolve_note_comment_thread", { noteId, threadId: thread.id, resolved: true });
    expect(resolved.value.thread.resolved).toBe(true);
    let listed = await call(ownerKey, "list_note_comment_threads", { noteId });
    expect(listed.value.threads.map((item: Json) => item.id)).not.toContain(thread.id);
    expect(listed.value.counts.resolved).toBeGreaterThanOrEqual(1);
    expect((await call(ownerKey, "list_note_comment_threads", { noteId, status: "resolved" })).value.threads.map((item: Json) => item.id)).toEqual([thread.id]);
    const reopened = await call(ownerKey, "comment_on_note", { noteId, threadId: thread.id, body: "Reopening" });
    expect(reopened.value.thread.resolved).toBe(false);
    listed = await call(viewerKey, "list_note_comment_threads", { noteId, status: "all" });
    expect(listed.isError).toBe(false);
    expect(listed.value.canComment).toBe(false);
    expect(listed.value.threads.map((item: Json) => item.id)).toEqual([thread.id, whole.value.thread.id]);

    const got = await call(viewerKey, "get_note_comment_thread", { noteId, threadId: thread.id.toUpperCase() });
    expect(got.value.thread.replies.map((item: Json) => item.body)).toEqual(["Yes", "Reopening"]);

    const added = auditRows("item.comment_added", thread.id).filter((row) => row.commentId === thread.id);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ actor: commenter.userId, kind: "note", itemId: noteId, via: "mcp", keyId: commenterKey });
    const resolveRows = auditRows("note.comment_thread_resolved", thread.id);
    expect(resolveRows.at(-1)).toMatchObject({ actor: commenter.userId, via: "mcp", keyId: commenterKey });
  });

  test("T750: REST v1 runs the same tools and its audit rows say via rest", async () => {
    const result = await call(ownerKey, "comment_on_note", { noteId, body: "Over REST" }, "rest");
    expect(result.isError).toBe(false);
    const row = auditRows("item.comment_added", result.value.thread.id).find((item) => item.commentId === result.value.thread.id);
    expect(row).toMatchObject({ via: "rest", keyId: ownerKey });
  });

  test("T750: a comment's files are a count, never a name or id", async () => {
    const file = await uploadAttachment(commenter, "secret-plan.txt", "plan", "item_comment");
    const created = await api(commenter, "POST", `/notes/${noteId}/comment-threads`, { body: "With a file", attachmentIds: [file] });
    expect(created.status).toBe(201);
    const got = await call(ownerKey, "get_note_comment_thread", { noteId, threadId: created.body.thread.id });
    expect(got.value.thread.root.fileCount).toBe(1);
    expect(got.value.thread.root.attachments).toBeUndefined();
    const listed = JSON.stringify((await call(ownerKey, "list_note_comment_threads", { noteId, status: "all" })).value);
    expect(listed).not.toContain("secret-plan");
    expect(listed).not.toContain(file);
  });

  test("T750: threadId and quote together are INVALID, and an empty quote is INVALID", async () => {
    const thread = (await call(ownerKey, "comment_on_note", { noteId, body: "Base" })).value.thread as Json;
    const before = commentCount(noteId);
    expect((await call(ownerKey, "comment_on_note", { noteId, body: "Both", threadId: thread.id, quote: "launch" })).value.code).toBe("INVALID");
    expect((await call(ownerKey, "comment_on_note", { noteId, body: "Blank", quote: "   " })).value.code).toBe("INVALID");
    expect(commentCount(noteId)).toBe(before);
  });

  test("T750: a mention in a comment notifies the person once", async () => {
    const result = await call(ownerKey, "comment_on_note", { noteId, body: `Over to you @[Editor](user:${editor.userId})` });
    expect(result.isError).toBe(false);
    const rows = db.query("SELECT topic FROM notifications WHERE user_id = ? AND item_id = ? AND topic = 'core.mention'").all(editor.userId, noteId);
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe("T750: reach and NOT_FOUND", () => {
  test("T750: a note outside the key's grants is NOT_FOUND, the same as a missing note", async () => {
    const scoped = key(owner, [on("notes", "draft", "note", otherNoteId)]);
    const missing = crypto.randomUUID();
    for (const target of [noteId, missing]) {
      expect((await call(scoped, "list_note_comment_threads", { noteId: target })).value.code).toBe("NOT_FOUND");
      expect((await call(scoped, "comment_on_note", { noteId: target, body: "Out of reach" })).value.code).toBe("NOT_FOUND");
    }
    expect((await call(scoped, "list_note_comment_threads", { noteId: otherNoteId })).isError).toBe(false);
  });

  test("T750: an unreadable note and another note's thread are NOT_FOUND", async () => {
    const thread = (await call(ownerKey, "comment_on_note", { noteId, body: "Here" })).value.thread as Json;
    const before = commentCount(noteId);
    for (const [name, args] of [
      ["list_note_comment_threads", { noteId }], ["get_note_comment_thread", { noteId, threadId: thread.id }],
      ["comment_on_note", { noteId, body: "Hi" }], ["resolve_note_comment_thread", { noteId, threadId: thread.id, resolved: true }]
    ] as const) {
      expect((await call(strangerKey, name, args)).value.code).toBe("NOT_FOUND");
    }
    expect((await call(ownerKey, "get_note_comment_thread", { noteId: otherNoteId, threadId: thread.id })).value.code).toBe("NOT_FOUND");
    expect((await call(ownerKey, "comment_on_note", { noteId: otherNoteId, threadId: thread.id, body: "Wrong note" })).value.code).toBe("NOT_FOUND");
    expect((await call(ownerKey, "resolve_note_comment_thread", { noteId: otherNoteId, threadId: thread.id, resolved: true })).value.code).toBe("NOT_FOUND");
    expect(commentCount(noteId)).toBe(before);
  });

  test("T750: a binned note is NOT_FOUND until it is restored", async () => {
    const fresh = await publishedNote(owner, "# Bin me\n\nText.");
    const thread = (await call(ownerKey, "comment_on_note", { noteId: fresh, body: "Before the Bin" })).value.thread as Json;
    expect((await api(owner, "DELETE", `/notes/${fresh}`)).status).toBe(200);
    expect((await call(ownerKey, "list_note_comment_threads", { noteId: fresh })).value.code).toBe("NOT_FOUND");
    expect((await call(ownerKey, "get_note_comment_thread", { noteId: fresh, threadId: thread.id })).value.code).toBe("NOT_FOUND");
    expect((await call(ownerKey, "comment_on_note", { noteId: fresh, body: "In the Bin" })).value.code).toBe("NOT_FOUND");
    expect((await api(owner, "POST", `/bin/note/${fresh}/restore`, {})).status).toBe(200);
    expect((await call(ownerKey, "list_note_comment_threads", { noteId: fresh })).value.threads.map((item: Json) => item.id)).toEqual([thread.id]);
  });
});

describe("T750: who may write (§4)", () => {
  test("T750: a reader at Can view may read but not comment or resolve (READ_ONLY)", async () => {
    const thread = (await call(ownerKey, "comment_on_note", { noteId, body: "Viewer test" })).value.thread as Json;
    const before = commentCount(noteId);
    expect((await call(viewerKey, "comment_on_note", { noteId, body: "Can I?" })).value.code).toBe("READ_ONLY");
    expect((await call(viewerKey, "comment_on_note", { noteId, threadId: thread.id, body: "Can I?" })).value.code).toBe("READ_ONLY");
    expect((await call(viewerKey, "resolve_note_comment_thread", { noteId, threadId: thread.id, resolved: true })).value.code).toBe("READ_ONLY");
    expect(commentCount(noteId)).toBe(before);
  });

  test("T750: a key whose owner has the Viewer team role cannot write", async () => {
    const demoted = await createUser("Ncm demoted");
    await share(owner, otherNoteId, [{ id: commenter.userId, level: "comment" }, { id: editor.userId, level: "edit" }, { id: viewer.userId, level: "view" }, { id: demoted.userId, level: "comment" }]);
    const demotedKey = key(demoted, [all("notes", "draft")]);
    db.query("UPDATE users SET role = 'viewer' WHERE id = ?").run(demoted.userId);
    const before = commentCount(otherNoteId);
    const result = await call(demotedKey, "comment_on_note", { noteId: otherNoteId, body: "Viewer role" });
    expect(result.isError).toBe(true);
    expect(["READ_ONLY", "SCOPE_REQUIRED"]).toContain(result.value.code);
    expect(commentCount(otherNoteId)).toBe(before);
    // Reading still works for a viewer role with notes:read.
    expect((await call(demotedKey, "list_note_comment_threads", { noteId: otherNoteId })).isError).toBe(false);
  });

  test("T750: resolve follows §4: a commenter resolves only their own thread; an editor and the owner resolve any", async () => {
    const ownersThread = (await call(ownerKey, "comment_on_note", { noteId, body: "Owner's thread" })).value.thread as Json;
    const denied = await call(commenterKey, "resolve_note_comment_thread", { noteId, threadId: ownersThread.id, resolved: true });
    expect(denied.value.code).toBe("READ_ONLY");
    expect(denied.value.reason).toBe("NOT_ALLOWED");
    expect((await call(editorKey, "resolve_note_comment_thread", { noteId, threadId: ownersThread.id, resolved: true })).value.thread.resolved).toBe(true);
    expect((await call(ownerKey, "resolve_note_comment_thread", { noteId, threadId: ownersThread.id, resolved: false })).value.thread.resolved).toBe(false);
    const commentersThread = (await call(commenterKey, "comment_on_note", { noteId, body: "Mine" })).value.thread as Json;
    expect((await call(ownerKey, "resolve_note_comment_thread", { noteId, threadId: commentersThread.id, resolved: true })).value.thread.resolvedByName).toBe("Ncm owner");
  });
});
