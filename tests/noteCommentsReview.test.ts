import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";
import { api } from "./support/attachments";
import { NOTE_THREAD_COMMENTS_MAX, NOTE_THREADS_MAX } from "../shared/noteComments";

const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { gateAnchor, gateForm } = await import("../server/notes/publishedAnchors");
const mail = await import("../server/mail");

/**
 * Fixes from the independent review of note comments (docs/plan/NOTE_COMMENTS.md, lane NCOMMENTS):
 * H1 (a busy note answers writes with their thread; the list keeps the newest), M2 (a reader who does
 * not see the draft gets an anchor only as far as the published text holds it, D1434 amendment, T745),
 * L2 (mark read up to what the panel showed), L4 (a reply through any route tells the thread).
 */

type Json = Record<string, any>;

async function save(session: Session, noteId: string, markdown: string) {
  const note = (await api(session, "GET", `/notes/${noteId}`)).body.note;
  const saved = await api(session, "PUT", `/notes/${noteId}/draft`, { revision: note.draft_revision ?? null, markdown });
  expect(saved.status).toBe(200);
  return saved.body.revision as number;
}

async function publish(session: Session, noteId: string, markdown: string) {
  const revision = await save(session, noteId, markdown);
  expect((await api(session, "POST", `/notes/${noteId}/publish`, { revision })).status).toBe(200);
}

async function publishedNote(owner: Session, markdown: string) {
  const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
  await publish(owner, noteId, markdown);
  return noteId;
}

async function share(owner: Session, noteId: string, people: Array<{ id: string; level: string }>) {
  const sheet = await request(`/notes/${noteId}/access`, {}, owner);
  const response = await request(`/notes/${noteId}/access`, { method: "PUT", headers: { "If-Match": sheet.headers.get("ETag")! }, body: JSON.stringify({ audience: "selected", people, groups: [] }) }, owner);
  expect(response.status).toBe(200);
}

const threads = (session: Session, noteId: string) => api(session, "GET", `/notes/${noteId}/comment-threads`);
const getThread = (session: Session, noteId: string, threadId: string) => api(session, "GET", `/notes/${noteId}/comment-threads/${threadId}`);
const start = (session: Session, noteId: string, body: Json) => api(session, "POST", `/notes/${noteId}/comment-threads`, body);
const reply = (session: Session, noteId: string, threadId: string, body: Json) => api(session, "POST", `/notes/${noteId}/comment-threads/${threadId}/replies`, body);

/** Raw rows, fast: `count` root comments (and `replies` replies under the first) dated in 2020, older than anything the routes write. */
function seedComments(noteId: string, authorId: string, count: number, replies = 0) {
  const insert = db.query("INSERT INTO item_comments (id, item_kind, item_id, parent_id, author_id, body_md, created_at, updated_at) VALUES (?, 'note', ?, ?, ?, ?, ?, ?)");
  const base = Date.parse("2020-01-01T00:00:00.000Z");
  const ids: string[] = [];
  db.transaction(() => {
    for (let index = 0; index < count; index += 1) {
      const id = Bun.randomUUIDv7();
      const at = new Date(base + index * 60_000).toISOString();
      insert.run(id, noteId, null, authorId, `Seeded ${index}`, at, at);
      ids.push(id);
    }
    for (let index = 0; index < replies; index += 1) {
      const at = new Date(base + 30_000 + index).toISOString();
      insert.run(Bun.randomUUIDv7(), noteId, ids[0]!, authorId, `Reply ${index}`, at, at);
    }
  })();
  return ids;
}

let owner: Session;
let commenter: Session;
let commenter2: Session;
let editor: Session;
let viewer: Session;

afterAll(() => { mail.setMailTransportForTests(null); });
beforeEach(() => resetMcpLimits());

beforeAll(async () => {
  mail.setMailTransportForTests(async () => ({ id: "msg_1" }));
  owner = await createUser("Ncr owner");
  commenter = await createUser("Ncr commenter");
  commenter2 = await createUser("Ncr second");
  editor = await createUser("Ncr editor");
  viewer = await createUser("Ncr viewer");
});

const people = () => [
  { id: commenter.userId, level: "comment" }, { id: commenter2.userId, level: "comment" }, { id: editor.userId, level: "edit" }, { id: viewer.userId, level: "view" }
];

describe("review H1: a busy note", () => {
  test(`review H1: at ${NOTE_THREADS_MAX + 1} threads a write answers 201 with its thread, get works, and the list keeps the newest`, async () => {
    const noteId = await publishedNote(owner, "# Busy\n\nLots of feedback.");
    await share(owner, noteId, people());
    const seeded = seedComments(noteId, owner.userId, NOTE_THREADS_MAX + 1);
    const started = await start(commenter, noteId, { body: "The newest thread" });
    expect(started.status).toBe(201);
    expect(started.body.thread.root.body).toBe("The newest thread");
    const threadId = started.body.thread.id as string;
    const got = await getThread(viewer, noteId, threadId);
    expect(got.status).toBe(200);
    expect(got.body.thread.id).toBe(threadId);
    // The oldest seeded thread is past the list's cap, yet it is still read and written by id.
    const oldest = seeded[0]!;
    expect((await getThread(owner, noteId, oldest)).status).toBe(200);
    const replied = await reply(commenter, noteId, oldest, { body: "Still answerable" });
    expect(replied.status).toBe(201);
    expect(replied.body.thread.replies.map((comment: Json) => comment.body)).toEqual(["Still answerable"]);
    const resolved = await api(owner, "PATCH", `/notes/${noteId}/comment-threads/${oldest}`, { resolved: true });
    expect(resolved.status).toBe(200);
    expect(resolved.body.thread.resolved).toBe(true);
    const listed = await threads(owner, noteId);
    expect(listed.status).toBe(200);
    expect(listed.body.truncated).toBe(true);
    const ids = listed.body.threads.map((thread: Json) => thread.id);
    expect(ids).toHaveLength(NOTE_THREADS_MAX);
    // Newest kept, still oldest first: the new thread last, the two oldest seeded ones out.
    expect(ids.at(-1)).toBe(threadId);
    expect(ids).not.toContain(seeded[0]);
    expect(ids).not.toContain(seeded[1]);
    expect(ids[0]).toBe(seeded[2]);
  });

  test("review H1: a thread with more than 1000 comment rows still answers a reply with itself; the list stays bounded and says it was cut", async () => {
    const noteId = await publishedNote(owner, "# Long thread\n\nText.");
    await share(owner, noteId, people());
    const [root] = seedComments(noteId, owner.userId, 1, NOTE_THREAD_COMMENTS_MAX + 5);
    const second = await start(commenter, noteId, { body: "Another thread" });
    expect(second.status).toBe(201);
    const replied = await reply(commenter, noteId, root!, { body: "Reply number many" });
    expect(replied.status).toBe(201);
    expect(replied.body.thread.replies).toHaveLength(NOTE_THREAD_COMMENTS_MAX + 6);
    const listed = await threads(commenter, noteId);
    // The newest thread fits; the huge older one would pass the comment budget, so it is left out.
    expect(listed.body.threads.map((thread: Json) => thread.id)).toEqual([second.body.thread.id]);
    expect(listed.body.truncated).toBe(true);
  });

  test("BL-7: the list's totals count every shown thread, open and resolved, past the list's cap, for every reader", async () => {
    const noteId = await publishedNote(owner, "# Counted\n\nText.");
    await share(owner, noteId, people());
    const seeded = seedComments(noteId, owner.userId, NOTE_THREADS_MAX + 3);
    // Two resolved (one past the cap), one deleted root without replies (not shown, not counted).
    for (const id of [seeded[0]!, seeded[10]!]) expect((await api(owner, "PATCH", `/notes/${noteId}/comment-threads/${id}`, { resolved: true })).status).toBe(200);
    db.query("UPDATE item_comments SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), seeded[1]!);
    // Another note's threads never count here.
    seedComments(await publishedNote(owner, "# Other\n\nText."), owner.userId, 4);
    const expected = { open: NOTE_THREADS_MAX + 3 - 1 - 2, resolved: 2 };
    for (const session of [owner, editor, commenter, viewer]) {
      const listed = await threads(session, noteId);
      expect(listed.body.truncated).toBe(true);
      expect(listed.body.threads.length).toBeLessThanOrEqual(NOTE_THREADS_MAX);
      expect(listed.body.totals).toEqual(expected);
    }
    // The badge's open count agrees.
    expect((await api(viewer, "GET", `/notes/${noteId}/comment-threads/summary`)).body.open).toBe(expected.open);
    // Someone who may not read the note gets no totals at all.
    const stranger = await createUser("Ncr stranger");
    expect((await threads(stranger, noteId)).status).toBe(404);
  });

  test("review H1: a list under the caps is not truncated", async () => {
    const noteId = await publishedNote(owner, "# Quiet\n\nText.");
    expect((await start(owner, noteId, { body: "One" })).status).toBe(201);
    expect((await threads(owner, noteId)).body).toMatchObject({ truncated: false });
  });
});

describe("review M2: anchors on text that is not published", () => {
  const key = (session: Session) => createApiKey(session.userId, { name: "Comments", surfaces: "both", grants: [{ module: "notes", permission: "draft", resourceKind: null, resourceId: null }], expiresInDays: 30 }).id;
  async function mcp(keyId: string, name: string, args: Json) {
    const result = await invokeMcpToolForTests(name, args, keyId, "mcp");
    expect(result.isError === true).toBe(false);
    return JSON.parse(result.content[0]!.text) as Json;
  }
  const anchorOf = async (session: Session, noteId: string, threadId: string) => {
    const got = (await getThread(session, noteId, threadId)).body.thread;
    const listed = (await threads(session, noteId)).body.threads.find((thread: Json) => thread.id === threadId);
    expect(listed.anchor).toEqual(got.anchor);
    expect(listed.anchorHidden).toBe(got.anchorHidden);
    return { anchor: got.anchor, anchorHidden: got.anchorHidden };
  };

  test("review M2: the owner anchors on draft-only text: a commenter and a viewer get no quote (HTTP and MCP) until it is published; the owner and an editor see it", async () => {
    const noteId = await publishedNote(owner, "# Plan\n\nWe ship on Friday.");
    await share(owner, noteId, people());
    await save(owner, noteId, "# Plan\n\nWe ship on Friday. Secret merger with Acme next week.");
    const anchor = { quote: "Secret merger with Acme", prefix: "We ship on Friday. ", suffix: " next week." };
    const started = await start(owner, noteId, { body: "Should this be here?", anchor });
    expect(started.status).toBe(201);
    expect(started.body.thread).toMatchObject({ anchor, anchorHidden: false });
    const threadId = started.body.thread.id as string;
    for (const session of [owner, editor]) expect(await anchorOf(session, noteId, threadId)).toEqual({ anchor, anchorHidden: false });
    for (const session of [commenter, viewer]) expect(await anchorOf(session, noteId, threadId)).toEqual({ anchor: null, anchorHidden: true });
    // A reply's response and a resolve's are the commenter's view too.
    const replied = await reply(commenter, noteId, threadId, { body: "What text?" });
    expect(replied.body.thread).toMatchObject({ anchor: null, anchorHidden: true });
    // MCP: no key sees drafts, not even the owner's own key.
    for (const session of [commenter, viewer, owner]) {
      const keyId = key(session);
      const listed = await mcp(keyId, "list_note_comment_threads", { noteId, status: "all" });
      const thread = listed.threads.find((item: Json) => item.id === threadId);
      expect(thread).toMatchObject({ anchor: null, anchorHidden: true });
      expect(JSON.stringify(listed)).not.toContain("merger");
      expect((await mcp(keyId, "get_note_comment_thread", { noteId, threadId })).thread).toMatchObject({ anchor: null, anchorHidden: true });
    }
    const viaKey = await mcp(key(commenter), "comment_on_note", { noteId, threadId, body: "From an agent" });
    expect(viaKey.thread).toMatchObject({ anchor: null, anchorHidden: true });
    // Published: everyone gets the quote with its context.
    await publish(owner, noteId, "# Plan\n\nWe ship on Friday. Secret merger with Acme next week.");
    for (const session of [commenter, viewer]) expect(await anchorOf(session, noteId, threadId)).toEqual({ anchor, anchorHidden: false });
    expect((await mcp(key(viewer), "get_note_comment_thread", { noteId, threadId })).thread).toMatchObject({ anchor, anchorHidden: false });
  });

  test("review M2: a quote that is published with draft-only context comes without its context", async () => {
    const noteId = await publishedNote(owner, "# Plan\n\nWe ship on Friday.");
    await share(owner, noteId, people());
    await save(owner, noteId, "# Plan\n\nConfidential intro. We ship on Friday.");
    const anchor = { quote: "We ship", prefix: "Confidential intro. ", suffix: " on Friday." };
    const threadId = (await start(editor, noteId, { body: "Wording", anchor })).body.thread.id as string;
    expect(await anchorOf(editor, noteId, threadId)).toEqual({ anchor, anchorHidden: false });
    for (const session of [commenter, viewer]) {
      expect(await anchorOf(session, noteId, threadId)).toEqual({ anchor: { quote: "We ship", prefix: "", suffix: "" }, anchorHidden: false });
    }
  });

  test("review M2: a never-published note's threads are not there for non-editors (D1764); an ex-editor keeps no draft text", async () => {
    const noteId = (await api(owner, "POST", "/notes", {})).body.note.id as string;
    await save(owner, noteId, "# Draft only\n\nNothing is published yet.");
    await share(owner, noteId, people());
    const threadId = (await start(editor, noteId, { body: "Hmm", anchor: { quote: "Nothing is published" } })).body.thread.id as string;
    expect((await anchorOf(owner, noteId, threadId)).anchorHidden).toBe(false);
    // D1764: a note never published does not exist for someone who may not edit it, threads included.
    expect((await getThread(commenter, noteId, threadId)).status).toBe(404);
    expect((await threads(commenter, noteId)).status).toBe(404);
    // The editor who wrote it is moved down to Can comment: their own thread (and its draft quote) is gone too.
    await share(owner, noteId, people().map((person) => person.id === editor.userId ? { ...person, level: "comment" } : person));
    expect((await getThread(editor, noteId, threadId)).status).toBe(404);
  });

  test("review M2: the comparison drops Markdown syntax and link destinations, and fails closed", () => {
    const gate = { form: gateForm("We **ship** on _Friday_. See [the plan](https://example.test/secret-plan) and `code`.".replace(/\]\([^)]*\)/g, "]")) };
    expect(gateAnchor({ quote: "We ship on Friday", prefix: "", suffix: "" }, gate)).toEqual({ anchor: { quote: "We ship on Friday", prefix: "", suffix: "" }, hidden: false });
    expect(gateAnchor({ quote: "the plan and code", prefix: "See ", suffix: "." }, gate).hidden).toBe(false);
    expect(gateAnchor({ quote: "secret plan", prefix: "", suffix: "" }, gate)).toEqual({ anchor: null, hidden: true });
    expect(gateAnchor({ quote: "We ship", prefix: "Hidden words ", suffix: "" }, gate)).toEqual({ anchor: { quote: "We ship", prefix: "", suffix: "" }, hidden: false });
    // No letter or digit: nothing to compare, so hidden; no published text: hidden.
    expect(gateAnchor({ quote: "—", prefix: "", suffix: "" }, gate).hidden).toBe(true);
    expect(gateAnchor({ quote: "We ship", prefix: "", suffix: "" }, null).hidden).toBe(true);
    expect(gateForm("Ünïcode ＡＢＣ 123")).toBe("ünïcodeabc123");
  });
});

describe("review L2: mark read up to what was shown", () => {
  test("review L2: upTo marks read up to that time, never later than now, never backwards; a comment posted after it stays unread", async () => {
    const noteId = await publishedNote(owner, "# Read\n\nText.");
    await share(owner, noteId, people());
    const first = (await start(commenter, noteId, { body: "Seen" })).body.thread;
    const shownUpTo = first.root.createdAt as string;
    await Bun.sleep(5);
    expect((await start(commenter2, noteId, { body: "Posted while the panel loaded" })).status).toBe(201);
    const marked = await api(owner, "POST", `/notes/${noteId}/comment-threads/read`, { upTo: shownUpTo });
    expect(marked.status).toBe(200);
    expect(marked.body.lastReadAt).toBe(shownUpTo);
    expect((await api(owner, "GET", `/notes/${noteId}/comment-threads/summary`)).body.unread).toBe(1);
    // Never backwards.
    const earlier = new Date(Date.parse(shownUpTo) - 60_000).toISOString();
    expect((await api(owner, "POST", `/notes/${noteId}/comment-threads/read`, { upTo: earlier })).body.lastReadAt).toBe(shownUpTo);
    // Never later than now.
    const before = new Date().toISOString();
    const future = (await api(owner, "POST", `/notes/${noteId}/comment-threads/read`, { upTo: "2999-01-01T00:00:00.000Z" })).body.lastReadAt as string;
    expect(future >= before && future <= new Date().toISOString()).toBe(true);
    expect((await api(owner, "GET", `/notes/${noteId}/comment-threads/summary`)).body.unread).toBe(0);
    // An empty body still means now; a malformed upTo is refused.
    expect((await api(owner, "POST", `/notes/${noteId}/comment-threads/read`)).status).toBe(200);
    expect((await api(owner, "POST", `/notes/${noteId}/comment-threads/read`, { upTo: "yesterday" })).status).toBe(400);
  });
});

describe("review L4: a reply through any route tells the thread", () => {
  const unread = (userId: string, noteId: string) => (db.query("SELECT COUNT(*) AS count FROM notifications WHERE user_id = ? AND item_id = ? AND topic = 'core.comment' AND read_at IS NULL").get(userId, noteId) as { count: number }).count;
  const markAllRead = () => db.query("UPDATE notifications SET read_at = ? WHERE topic = 'core.comment' AND read_at IS NULL").run(new Date().toISOString());

  test("review L4: a reply on the generic item comments route and through comment_on_item notifies the thread's participants", async () => {
    const noteId = await publishedNote(owner, "# Thread\n\nText.");
    await share(owner, noteId, people());
    const root = (await start(commenter, noteId, { body: "Question" })).body.thread.id as string;
    expect((await reply(commenter2, noteId, root, { body: "Me too" })).status).toBe(201);
    markAllRead();
    // The generic route, answering the root: the root's author hears as "replied", commenter2 as a participant.
    expect((await api(editor, "POST", `/items/note/${noteId}/comments`, { body: "Answer", parentId: root })).status).toBe(201);
    expect(unread(commenter2.userId, noteId)).toBe(1);
    expect(unread(commenter.userId, noteId)).toBe(1);
    markAllRead();
    const keyId = createApiKey(owner.userId, { name: "Item", surfaces: "both", grants: [{ module: "notes", permission: "draft", resourceKind: null, resourceId: null }, { module: "forms", permission: "write", resourceKind: null, resourceId: null }], expiresInDays: 30 }).id;
    const result = await invokeMcpToolForTests("comment_on_item", { item: { kind: "note", id: noteId }, body: "Owner via key", parentId: root }, keyId, "mcp");
    expect(result.content[0]!.text).not.toContain("\"code\"");
    for (const session of [commenter, commenter2, editor]) expect(unread(session.userId, noteId)).toBe(1);
  });
});
