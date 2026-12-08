import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, origin, type Session } from "./support/harness";
import { api, newChannel, openStream, person, post, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";
import { cpuMs } from "./support/cpuTime";

const { messageViews, messageRow, timeline } = await import("../server/messages/service");
const { previewCandidates } = await import("../server/messages/previews");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { notePath } = await import("../server/friendlyPaths");
const { agentNet } = await import("../server/agents/egress");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { createApiKey } = await import("../server/apiKeys");
const { messagePath } = await import("../shared/messages");

/**
 * Previews of Nook's own links (docs/plan/MESSAGES.md §10.2, D1587, T804, T805): per reader, when the
 * view is built, through the link chips' resolvers; a reader who cannot open the target gets exactly
 * what a link to nothing gives; never stored, never in forwards, search, notifications, webhooks or
 * key tools; at most 3; code ignored; outside links cost nothing and fetch nothing.
 */

retireUsersAfterFile();
let asha: Session;
let bo: Session;
let cy: Session;
let room: Json;
let secret: Json;
let noteId: string;
let noteTitle: string;

const strip = (view: Json) => {
  const { id: _id, seq: _seq, markdown: _markdown, text: _text, href: _href, createdAt: _createdAt, clientId: _clientId, ...rest } = view;
  return rest;
};

beforeAll(async () => {
  // An admin of this file's own, so the file can run alone (its accounts are retired at the end).
  await person("Prv Admin", "admin");
  asha = await person("Prv Asha");
  bo = await person("Prv Bo");
  cy = await person("Prv Cy");
  room = await newChannel(asha);
  expect((await api(asha, "POST", `/messages/channels/${room.id}/members`, { userIds: [bo.userId, cy.userId] })).status).toBe(200);
  // A private channel Cy is not in.
  secret = await newChannel(asha, { kind: "private", name: uniqueName("secret") });
  noteId = (await api(asha, "POST", "/notes", { folderId: null })).body.note.id as string;
  noteTitle = uniqueName("Acquisition plan");
  db.query("UPDATE notes SET title = ? WHERE id = ?").run(noteTitle, noteId);
});
beforeEach(() => resetMessagePostLimit());
afterAll(() => { /* nothing kept */ });

describe("T804: per reader, nothing learned without access", () => {
  test("the owner gets the note's card; a reader without access, a missing id and a malformed link get identical views", async () => {
    const friendly = notePath(noteId);
    const withLink = await post(bo, room.id, `see [the plan](${friendly})`);
    const missing = await post(bo, room.id, `see [the plan](/notes/${crypto.randomUUID()})`);
    const malformed = await post(bo, room.id, "see [the plan](/notes/%zz-not-a-ref)");
    const asAsha = (await api(asha, "GET", `/messages/messages/${withLink.message.id}`)).body.message;
    expect(asAsha.previews).toEqual([{ href: friendly, kind: "note", title: noteTitle, icon: "file-text" }]);
    const views = await Promise.all([withLink, missing, malformed].map(async (item) => (await api(cy, "GET", `/messages/messages/${item.message.id}`)).body.message as Json));
    for (const view of views) expect(view.previews).toEqual([]);
    const shapes = views.map((view) => JSON.stringify(strip(view)));
    expect(shapes[1]).toBe(shapes[0]);
    expect(shapes[2]).toBe(shapes[0]);
    // An absolute URL on this instance's origin resolves; another host never does.
    const absolute = await post(bo, room.id, `${origin}/notes/${noteId} and https://example.org/notes/${noteId}`);
    expect((await api(asha, "GET", `/messages/messages/${absolute.message.id}`)).body.message.previews.map((preview: Json) => preview.kind)).toEqual(["note"]);
    // The title never reaches anything stored with the message.
    expect(JSON.stringify(messageRow(withLink.message.id))).not.toContain(noteTitle);
  });

  test("a channel and a message permalink preview only for people who can read them; a private channel's link gives others nothing", async () => {
    const inside = await post(asha, secret.id, "quarterly numbers are in\nsecond line");
    const href = messagePath(secret.name, secret.shortId, inside.message.id);
    const sharing = await post(asha, room.id, `look: ${origin}${secret.href} and [this](${href})`);
    const asAsha = (await api(asha, "GET", `/messages/messages/${sharing.message.id}`)).body.message;
    expect(asAsha.previews).toEqual([
      { href: secret.href, kind: "channel", title: `#${secret.name}`, icon: "lock" },
      { href, kind: "message", title: expect.stringMatching(/^Prv Asha [0-9a-f]{4}: quarterly numbers are in$/), subtitle: `in #${secret.name}`, icon: "message-square" }
    ]);
    expect((await api(cy, "GET", `/messages/messages/${sharing.message.id}`)).body.message.previews).toEqual([]);
  });

  test("two people on the same stream event get their own previews, never each other's", async () => {
    const ashaStream = await openStream(asha);
    const cyStream = await openStream(cy);
    try {
      await Bun.sleep(100);
      const posted = await post(bo, room.id, `stream [plan](${notePath(noteId)})`);
      const forAsha = await ashaStream.waitFor((frame) => frame.event === "message.created" && frame.data.messageId === posted.message.id);
      const forCy = await cyStream.waitFor((frame) => frame.event === "message.created" && frame.data.messageId === posted.message.id);
      expect(forAsha!.data.message.previews.map((preview: Json) => preview.title)).toEqual([noteTitle]);
      expect(forCy!.data.message.previews).toEqual([]);
      expect(JSON.stringify(cyStream.frames)).not.toContain(noteTitle);
    } finally {
      await ashaStream.close();
      await cyStream.close();
    }
  });

  test("never in forwards' snapshots, search hits, notifications, webhook payloads or key tools", async () => {
    const source = await post(bo, room.id, `@[Asha](user:${asha.userId}) findme-${noteId.slice(0, 8)} ${notePath(noteId)}`);
    const other = await newChannel(asha);
    const forwarded = await api(asha, "POST", `/messages/messages/${source.message.id}/forward`, { targets: [other.id] });
    expect(forwarded.status).toBe(201);
    const copy = forwarded.body.messages[0] as Json;
    expect(copy.previews).toEqual([]);
    expect(JSON.stringify(copy.forward)).not.toContain(noteTitle);
    const searched = await api(asha, "GET", `/messages/search?q=findme-${noteId.slice(0, 8)}`);
    expect(searched.status).toBe(200);
    expect(JSON.stringify(searched.body)).not.toContain(noteTitle);
    expect(JSON.stringify(db.query("SELECT title, body FROM notifications WHERE user_id = ? AND module = 'messages'").all(asha.userId))).not.toContain(noteTitle);
    expect(JSON.stringify(db.query("SELECT payload FROM message_webhook_deliveries").all())).not.toContain(noteTitle);
    // Asha's own key reads the message without previews (a key never gets them).
    const key = createApiKey(asha.userId, { name: "Prv key", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
    const read = await invokeMcpToolForTests("get_message", { messageId: source.message.id }, key.id) as Json;
    expect(read.content[0].text).not.toContain(noteTitle);
    expect(JSON.parse(read.content[0].text).message.previews).toBeUndefined();
  });
});

describe("T805: bounded, batched, nothing fetched", () => {
  test("at most 10 candidates per message; code ignored; plain text and outside links are not candidates", () => {
    const links = Array.from({ length: 12 }, () => `/notes/${crypto.randomUUID()}`);
    expect(previewCandidates(links.map((link) => `[x](${link})`).join(" ")).map((candidate) => candidate.href)).toEqual(links.slice(0, 10));
    expect(previewCandidates(`\`/notes/${noteId}\`\n\`\`\`\nhttp://localhost/notes/${noteId}\n\`\`\``)).toHaveLength(0);
    expect(previewCandidates(`MYT-12 and notes/${noteId} and https://example.org/notes/${noteId} and mailto:a@b.c`)).toHaveLength(0);
    expect(previewCandidates(`[a](/notes/${noteId}) [b](/notes/${noteId})`)).toHaveLength(1);
  });

  test("a 100-message page with 1,000 internal links resolves within budget and never touches the network", () => {
    const rows: Array<ReturnType<typeof messageRow> & object> = [];
    const insert = db.query(`INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at)
      VALUES (?, (SELECT value + 1 FROM message_seq WHERE id = 1), ?, 'user', ?, ?, '', ?)`);
    db.transaction(() => {
      for (let index = 0; index < 100; index += 1) {
        const id = Bun.randomUUIDv7();
        // MSG-E fixes (B6): 10 internal links, the readable ones after six nobody here can open, then more.
        const unreadable = Array.from({ length: 6 }, () => `[u](/notes/${crypto.randomUUID()})`);
        const body = [...unreadable, `[n](${notePath(noteId)})`, `[c](${secret.href})`, `${origin}/notes/${crypto.randomUUID()}`, `[r](${room.href})`, `[late](/notes/${noteId})`, `https://example.org/x/${index}`].join(" ");
        insert.run(id, room.id, bo.userId, body, new Date().toISOString());
        db.query("UPDATE message_seq SET value = value + 1 WHERE id = 1").run();
        rows.push(messageRow(id)!);
      }
    })();
    const channel = db.query("SELECT name, short_id FROM channels WHERE id = ?").get(room.id) as { name: string; short_id: string };
    const touched: string[] = [];
    const restore = { resolve: agentNet.resolve, fetch: agentNet.fetch, global: globalThis.fetch };
    agentNet.resolve = async (host: string) => { touched.push(host); return []; };
    agentNet.fetch = async (url: string) => { touched.push(url); throw new Error("no network"); };
    globalThis.fetch = (async (input: unknown) => { touched.push(String(input)); throw new Error("no network"); }) as unknown as typeof fetch;
    let views: Json[] = [];
    try {
      views = messageViews(rows as never, channel, asha.userId) as Json[];
      messageViews(rows as never, channel, asha.userId);
      const spent = cpuMs(() => { views = messageViews(rows as never, channel, asha.userId) as Json[]; });
      console.log(`previews: 100 messages, 1,000 internal links, ${spent.toFixed(1)} ms CPU`);
      expect(spent).toBeLessThan(400);
      const spentCy = cpuMs(() => messageViews(rows as never, channel, cy.userId));
      expect(spentCy).toBeLessThan(400);
    } finally {
      agentNet.resolve = restore.resolve;
      agentNet.fetch = restore.fetch;
      globalThis.fetch = restore.global;
    }
    expect(touched).toEqual([]);
    // The first 3 Asha can open, wherever they stand among the 10 considered (the 11th is never read).
    for (const view of views) expect(view.previews.map((preview: Json) => preview.kind)).toEqual(["note", "channel", "channel"]);
    // Cy can open only the room: one card, not none (an unreadable link never takes a place).
    const ids = new Set(rows.map((row) => row.id));
    const asCy = timeline(room.id, cy.userId, { limit: 100 }).messages.filter((view) => ids.has(view.id));
    expect(asCy).toHaveLength(100);
    for (const view of asCy) expect((view.previews ?? []).map((preview) => preview.href)).toEqual([room.href]);
  });
});
