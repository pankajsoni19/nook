import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, post, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetMessageSearchLimit, matchQuery } = await import("../server/messages/search");
const { searchScope, registeredSearchScopes } = await import("../server/searchRegistry");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests, mcpToolSpecs } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { NOOK_AGENT_TOOLS } = await import("../server/agents/nookBridge");

/**
 * Messages MSG-B: search (docs/plan/MESSAGES.md §7.6, D1541, T775). The access predicate is inside the
 * FTS query before LIMIT (an unreadable row is never returned, counted, or paged over), edits reindex,
 * deletes leave the index, user text never reaches MATCH as syntax, 20 searches per 10 s, the ⌘K
 * scope, and `search_messages` limited to the key's reach.
 */

let owner: Session;
let member: Session;
let viewer: Session;
let guest: Session;
let admin: Session;
let open: Json;
let closed: Json;
const word = `quokka${Math.random().toString(36).slice(2, 7)}`;

const search = async (session: Session, query: Record<string, string>) => api(session, "GET", `/messages/search?${new URLSearchParams(query)}`);
const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json, structured: result.structuredContent as Json | undefined };
};

beforeAll(async () => {
  owner = await person("Srch Owner");
  member = await person("Srch Member");
  viewer = await person("Srch Viewer", "viewer");
  guest = await person("Srch Guest", "guest");
  admin = await person("Srch Admin", "admin");
  open = await newChannel(owner);
  closed = await newChannel(owner, { kind: "private" });
  await api(owner, "POST", `/messages/channels/${closed.id}/members`, { userIds: [member.userId] });
  resetMessagePostLimit();
  // Many private hits first, then one public hit: a filter after LIMIT would return nothing.
  for (let n = 0; n < 30; n += 1) await post(owner, closed.id, `private ${word} number ${n}`);
  resetMessagePostLimit();
  await post(owner, open.id, `public ${word} café`);
});
beforeEach(() => resetMessageSearchLimit());

describe("T775 the predicate is inside the query", () => {
  test("a private channel's hits never appear nor count for people outside it; members see both", async () => {
    for (const outsider of [viewer, admin]) {
      const result = await search(outsider, { q: word, limit: "1" });
      expect(result.status).toBe(200);
      expect(result.body.hits.map((hit: Json) => hit.channel.id)).toEqual([open.id]);
      expect(result.body.nextCursor).toBeNull();
    }
    const asMember = await search(member, { q: word, limit: "50" });
    expect(asMember.body.hits).toHaveLength(31);
    expect(asMember.body.hits[0].channel.id).toBe(open.id);
    // A guest who is in neither sees nothing; the private channel filter is 404 for outsiders.
    expect((await search(guest, { q: word })).body.hits).toEqual([]);
    expect((await search(viewer, { q: word, channel: closed.id })).status).toBe(404);
    expect((await search(member, { q: word, channel: closed.id, limit: "5" })).body.hits).toHaveLength(5);
  });

  test("hits carry a snippet, a brief of the message (no body), the conversation and a permalink; paged newest first", async () => {
    const first = await search(member, { q: word, limit: "10" });
    const hit = first.body.hits[1] as Json;
    expect(Object.keys(hit).sort()).toEqual(["channel", "message", "snippet"]);
    expect(Object.keys(hit.message).sort()).toEqual(["author", "channelId", "createdAt", "editedAt", "href", "id", "seq", "threadRootId", "via"]);
    expect(hit.snippet).toContain(word);
    expect(hit.channel).toMatchObject({ id: closed.id, kind: "private", title: closed.name });
    expect(hit.message.href).toContain(`/m/${hit.message.id}`);
    const seqs = first.body.hits.map((item: Json) => item.message.seq);
    expect([...seqs].sort((a: number, b: number) => b - a)).toEqual(seqs);
    const next = await search(member, { q: word, limit: "10", cursor: first.body.nextCursor });
    expect(next.body.hits[0].message.seq).toBeLessThan(seqs.at(-1));
    expect((await search(member, { q: word, cursor: "x" })).status).toBe(400);
    // Diacritics folded, prefixes match, from= narrows.
    expect((await search(viewer, { q: "cafe" })).body.hits.length).toBeGreaterThan(0);
    expect((await search(viewer, { q: word.slice(0, 4) })).body.hits.length).toBeGreaterThan(0);
    expect((await search(member, { q: word, from: member.userId })).body.hits).toEqual([]);
    expect((await search(member, { q: word, from: owner.userId, limit: "3" })).body.hits).toHaveLength(3);
  });

  test("edits reindex, deletes leave the index, tombstones too", async () => {
    resetMessagePostLimit();
    const fresh = `wombat${Math.random().toString(36).slice(2, 7)}`;
    const posted = await post(owner, open.id, `before ${fresh}`);
    expect((await search(owner, { q: fresh })).body.hits).toHaveLength(1);
    await api(owner, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: "after edit" });
    expect((await search(owner, { q: fresh })).body.hits).toEqual([]);
    expect((await search(owner, { q: "after edit" })).body.hits.some((hit: Json) => hit.message.id === posted.message.id)).toBe(true);
    await api(owner, "DELETE", `/messages/messages/${posted.message.id}`);
    expect(db.query("SELECT COUNT(*) AS n FROM message_fts WHERE rowid = ?").get(posted.message.seq)).toEqual({ n: 0 });
    const root = await post(owner, open.id, `tomb ${fresh}`);
    await post(owner, open.id, "reply", { threadRootId: root.message.id });
    await api(owner, "DELETE", `/messages/messages/${root.message.id}`);
    expect((await search(owner, { q: fresh })).body.hits).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM message_fts WHERE rowid = ?").get(root.message.seq)).toEqual({ n: 0 });
  });

  test("user text never reaches MATCH as syntax", async () => {
    // The tokenizer's words only, quoted; one character ignored, two exact, three or more a prefix (T775).
    expect(matchQuery('a" OR body:x NEAR(y) *')).toBe('"OR" "body"* "NEAR"*');
    for (const q of ['"', "NOT", "a AND", "(", "body:", "^x", "*", "-x", ""]) {
      const result = await search(owner, { q });
      expect({ q, status: result.status }).toEqual({ q, status: 200 });
    }
    expect((await search(owner, { q: "x".repeat(201) })).status).toBe(400);
  });

  test("20 searches per 10 seconds per person", async () => {
    let status = 200;
    for (let n = 0; n < 21; n += 1) status = (await search(viewer, { q: word })).status;
    expect(status).toBe(429);
    expect((await search(member, { q: word })).status).toBe(200);
  });
});

describe("⌘K and agents", () => {
  test("the messages scope: guests included, limited by the predicate, results open the message", async () => {
    const scope = searchScope("messages")!;
    expect(scope).toMatchObject({ label: "Messages", module: "messages", roles: ["admin", "member", "viewer", "guest"] });
    expect(registeredSearchScopes().map((item) => item.scope)).toEqual(expect.arrayContaining(["channels", "messages"]));
    const asViewer = await scope.search({ userId: viewer.userId, role: "viewer", q: word, limit: 5 });
    expect(asViewer.results.map((item) => item.kind)).toEqual(["message"]);
    expect(asViewer.results[0]!.title).toBe(`${(db.query("SELECT display_name FROM users WHERE id = ?").get(owner.userId) as { display_name: string }).display_name} in #${open.name}`);
    expect(asViewer.results[0]!.href).toContain("/m/");
    const asMember = await scope.search({ userId: member.userId, role: "member", q: word, limit: 5 });
    expect(asMember.results).toHaveLength(5);
    expect(asMember.truncated).toBe(true);
    expect((await scope.search({ userId: guest.userId, role: "guest", q: word, limit: 5 })).results).toEqual([]);
    const all = await api(viewer, "GET", `/search?scope=all&q=${word}`);
    expect(all.status).toBe(200);
    expect((all.body.sections as Json[]).find((section) => section.scope === "messages")?.results.length).toBe(1);
  });

  test("search_messages: declared, read scope, untrusted wording; reach = member conversations ∩ grant", async () => {
    resetMcpLimits();
    const spec = mcpToolSpecs.find((entry) => entry.name === "search_messages")!;
    expect(spec.scopes).toEqual(["messages:read"]);
    expect(spec.outputSchema).toBeDefined();
    expect(spec.description).toContain("untrusted");
    expect(NOOK_AGENT_TOOLS.has("search_messages")).toBe(true);
    const all = createApiKey(member.userId, { name: "all", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
    const found = await call("search_messages", { query: word, limit: 50 }, all.id);
    expect(found.error).toBe(false);
    // The member is in the private channel only (not the public one they could browse): keys see member conversations.
    expect(new Set(found.body.hits.map((hit: Json) => hit.channelId))).toEqual(new Set([closed.id]));
    expect(found.structured?.hits).toHaveLength(30);
    expect(found.body.hits[0]).toMatchObject({ snippet: expect.stringContaining(word), url: expect.stringContaining("/m/"), channel: { id: closed.id, title: closed.name } });
    const named = createApiKey(owner.userId, { name: "named", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: "channel", resourceId: open.id }] });
    expect(new Set((await call("search_messages", { query: word, limit: 50 }, named.id)).body.hits.map((hit: Json) => hit.channelId))).toEqual(new Set([open.id]));
    expect((await call("search_messages", { query: word, channelId: closed.id }, named.id)).body.code).toBe("NOT_FOUND");
    const outsiderKey = createApiKey(admin.userId, { name: "admin", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "read", resourceKind: null, resourceId: null }] });
    expect((await call("search_messages", { query: word }, outsiderKey.id)).body.hits).toEqual([]);
    expect((await call("search_messages", { query: word, limit: 51 }, all.id)).error).toBe(true);
  });
});
