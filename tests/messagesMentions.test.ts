import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bareUser, bellRows, channelMention, mention, newChannel, openDm, openStream, person, post, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { setSseTimingForTests } = await import("../server/longRequests");
const { registeredMailTemplate } = await import("../server/mail/registry");
const { MESSAGES_MAIL_TEMPLATE, messagesMailTemplates } = await import("../server/messages/notifications");
const { readEmailPrefs, prefsAllow } = await import("../server/mail/prefs");
const { MAIL_CATEGORIES } = await import("../server/mail/templates/types");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { createIntegration } = await import("../server/team/serviceAccounts");
const { blankCode, extractMentions } = await import("../shared/messages");
const mail = await import("../server/mail");

/**
 * Messages MSG-B: mentions (§7.3, D1538), notifications (§7.4, D1539), thread follows and the Threads
 * and Mentions views (§7.5, D1540), and the unread summary (D1536). Threats: T773 (members only; no
 * text in titles or mail; mail re-resolved), T774 (flooding: @channel limits, keys and bots, one bell
 * row per conversation or thread, coalesced mail), T768 (nobody else's follow or read state), T778
 * (counts only, the caller's own).
 */

let asha: Session;
let bo: Session;
let cy: Session;
let outsider: Session;
let viewer: Session;
let channel: Json;

const posts = async (session: Session, channelId: string, markdown: string, extra: Json = {}) => {
  resetMessagePostLimit();
  return post(session, channelId, markdown, extra);
};
const summary = async (session: Session, id: string) => (await api(session, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === id) as Json | undefined;
const mails = (userId: string) => db.query("SELECT payload, category, status, coalesce_key FROM mail_outbox WHERE user_id = ? AND template = ?").all(userId, MESSAGES_MAIL_TEMPLATE) as Array<{ payload: string; category: string; status: string; coalesce_key: string }>;
const recipient = (session: Session) => ({ id: session.userId, email: "x@example.test", displayName: "x", role: "member", tz: "UTC" });
const call = async (name: string, args: unknown, keyId: string) => {
  const result = await invokeMcpToolForTests(name, args, keyId) as Json;
  return { error: Boolean(result.isError), body: JSON.parse(result.content[0].text) as Json };
};

beforeAll(async () => {
  mail.setMailTransportForTests(async () => ({ id: "msg_1" }));
  asha = await person("Men Asha");
  bo = await person("Men Bo");
  cy = await person("Men Cy");
  outsider = await person("Men Outsider");
  viewer = await person("Men Viewer", "viewer");
  channel = await newChannel(asha, { kind: "private" });
  await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId, cy.userId, viewer.userId] });
});
afterAll(() => { mail.setMailTransportForTests(null); });

describe("extraction (D1538)", () => {
  test("mentions inside code spans and fenced blocks are ignored; at most 50; @channel ids", () => {
    const id = "0190c3d2-7b1e-7000-8000-000000000001";
    const other = "0190c3d2-7b1e-7000-8000-000000000002";
    expect(extractMentions(`hi @[A](user:${id}) \`@[B](user:${other})\``)).toEqual({ userIds: [id], channelIds: [] });
    expect(extractMentions(`\`\`\`\n@[B](user:${other})\n\`\`\`\n@[A](user:${id.toUpperCase()})`).userIds).toEqual([id]);
    expect(extractMentions(`~~~js\n@[B](user:${other})\n~~~`).userIds).toEqual([]);
    expect(extractMentions(`\`\`two @[B](user:${other}) ticks\`\` @[A](user:${id})`).userIds).toEqual([id]);
    // An unclosed backtick is not code (CommonMark); an unclosed fence runs to the end.
    expect(extractMentions(`a \` @[A](user:${id})`).userIds).toEqual([id]);
    expect(extractMentions(`\`\`\`\n@[A](user:${id})`).userIds).toEqual([]);
    const many = Array.from({ length: 60 }, (_, n) => `@[P](user:0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")})`).join(" ");
    expect(extractMentions(many).userIds).toHaveLength(50);
    expect(extractMentions(`${channelMention(id)} and ${channelMention(id)}`).channelIds).toEqual([id]);
    // Linear on hostile input (no backtracking): 40,000 backticks and spaces.
    const started = performance.now();
    blankCode("` ".repeat(20_000));
    blankCode("`".repeat(40_000));
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("T773 mentions reach members only", () => {
  test("a member is recorded and notified; a non-member is not, and the author is told (only about people they may see)", async () => {
    const posted = await posts(asha, channel.id, `Hey ${mention(bo, "Bo")} and ${mention(outsider, "Out")}`);
    expect(posted.notInChannel.map((p: Json) => p.id)).toEqual([outsider.userId]);
    expect(posted.warnings).toEqual([]);
    // A non-member's name is not resolved (T776): readers see the label the author typed.
    expect(posted.message.mentions).toEqual({ users: { [bo.userId]: expect.stringContaining("Men Bo") }, channel: false, me: false });
    expect(db.query("SELECT user_id, kind FROM message_mentions WHERE message_id = ?").all(posted.message.id)).toEqual([{ user_id: bo.userId, kind: "user" }]);
    // The mentioned member sees `me`; nobody else's state is in their copy.
    const asBo = (await api(bo, "GET", `/messages/messages/${posted.message.id}`)).body.message as Json;
    expect(asBo.mentions.me).toBe(true);
    expect((await api(cy, "GET", `/messages/messages/${posted.message.id}`)).body.message.mentions.me).toBe(false);
    // The outsider: no bell row, no mail, nothing about the channel.
    expect(bellRows(outsider.userId)).toEqual([]);
    expect(mails(outsider.userId)).toEqual([]);
    const row = bellRows(bo.userId).find((item) => item.topic === "messages.mention")!;
    expect(row.title).toBe(`${(db.query("SELECT display_name FROM users WHERE id = ?").get(asha.userId) as { display_name: string }).display_name} mentioned you in #${channel.name}`);
    expect(row.title).not.toContain("Hey");
    expect(row.href).toBe(posted.message.href);
    // A guest author is told about nobody they could not otherwise see.
    const guest = await person("Men Guest", "guest");
    await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [guest.userId] });
    const byGuest = await posts(guest, channel.id, `ping ${mention(outsider, "Out")}`);
    expect(byGuest.notInChannel).toEqual([]);
    await api(asha, "DELETE", `/messages/channels/${channel.id}/members/${guest.userId}`);
  });

  test("renames show at read time; a mention renders from the map", async () => {
    const posted = await posts(asha, channel.id, `cc ${mention(cy, "Old name")}`);
    db.query("UPDATE users SET display_name = ? WHERE id = ?").run("Men Cy Renamed", cy.userId);
    const view = (await api(asha, "GET", `/messages/messages/${posted.message.id}`)).body.message as Json;
    expect(view.mentions.users[cy.userId]).toBe("Men Cy Renamed");
  });

  test("edits: added mentions notify, removed ones go (and leave the badge)", async () => {
    const before = bellRows(cy.userId).length;
    const posted = await posts(asha, channel.id, "no one yet");
    const edited = await api(asha, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: `now ${mention(cy, "Cy")}` });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ notInChannel: [], warnings: [] });
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(posted.message.id)).toEqual([{ user_id: cy.userId }]);
    expect(bellRows(cy.userId).length).toBeGreaterThanOrEqual(before);
    expect(bellRows(cy.userId).some((row) => row.topic === "messages.mention" && row.read_at === null)).toBe(true);
    const count = (await summary(cy, channel.id))!.mentionCount;
    await api(asha, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: "never mind" });
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(posted.message.id)).toEqual([]);
    expect((await summary(cy, channel.id))!.mentionCount).toBe(count - 1);
  });

  test("code is not a mention", async () => {
    const posted = await posts(asha, channel.id, `\`${mention(bo, "Bo")}\``);
    expect(db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(posted.message.id)).toEqual({ n: 0 });
  });
});

describe("T774 @channel and flooding", () => {
  test("anyone in a conversation of up to 30; managers only above; the refusal is a warning and the text stays", async () => {
    const posted = await posts(cy, channel.id, `heads up ${channelMention(channel.id)}`);
    expect(posted.warnings).toEqual([]);
    expect(posted.message.mentions.channel).toBe(true);
    const kinds = db.query("SELECT user_id, kind FROM message_mentions WHERE message_id = ? ORDER BY user_id").all(posted.message.id) as Array<{ user_id: string; kind: string }>;
    expect(kinds.map((row) => row.user_id).sort()).toEqual([asha.userId, bo.userId, viewer.userId].sort());
    expect(kinds.every((row) => row.kind === "channel")).toBe(true);
    expect(bellRows(viewer.userId).some((row) => row.title.includes("mentioned @channel in #"))).toBe(true);
    // A big channel: 31 members.
    const big = await newChannel(asha);
    const crowd = [await person("Men crowd 0"), ...Array.from({ length: 29 }, (_, n) => bareUser(`Men crowd ${n + 1}`))];
    await api(asha, "POST", `/messages/channels/${big.id}/members`, { userIds: crowd.map((p) => p.userId) });
    const plain = await posts(crowd[0]!, big.id, `all ${channelMention(big.id)}`);
    expect(plain.warnings.map((item: Json) => item.code)).toEqual(["CHANNEL_MENTION_NOT_ALLOWED"]);
    expect(plain.message.mentions.channel).toBe(false);
    expect(plain.message.markdown).toContain("@[channel]");
    expect(db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(plain.message.id)).toEqual({ n: 0 });
    expect((await api(crowd[0]!, "GET", `/messages/channels/${big.id}/mentionable`)).body.canMentionChannel).toBe(false);
    const byOwner = await posts(asha, big.id, `all ${channelMention(big.id)}`);
    expect(byOwner.warnings).toEqual([]);
    expect((db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(byOwner.message.id) as { n: number }).n).toBe(30);
    // Another conversation's @channel does nothing here.
    const elsewhere = await posts(asha, channel.id, `x ${channelMention(big.id)}`);
    expect(elsewhere.message.mentions.channel).toBe(false);
  });

  test("keys and integrations cannot @channel; their direct mentions still work", async () => {
    resetMcpLimits();
    const key = createApiKey(asha.userId, { name: "men", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const viaKey = await call("post_message", { channelId: channel.id, text: `${channelMention(channel.id)} and ${mention(bo, "Bo")}` }, key.id);
    expect(viaKey.error).toBe(false);
    const rows = db.query("SELECT user_id, kind FROM message_mentions WHERE message_id = ?").all(viaKey.body.message.id);
    expect(rows).toEqual([{ user_id: bo.userId, kind: "user" }]);
    const admin = bareUser("Men admin", "admin");
    const bot = createIntegration({ id: admin.userId, role: "admin" }, { name: `Men bot ${Math.random().toString(36).slice(2, 6)}`, role: "member" });
    await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bot.id] });
    const botKey = createApiKey(bot.id, { name: "bot", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] }, { actorId: admin.userId });
    const byBot = await call("post_message", { channelId: channel.id, text: channelMention(channel.id) }, botKey.id);
    expect(byBot.error).toBe(false);
    expect(db.query("SELECT COUNT(*) AS n FROM message_mentions WHERE message_id = ?").get(byBot.body.message.id)).toEqual({ n: 0 });
    // Integrations are never notified (a mention of the bot records nothing that reaches a bell).
    await posts(asha, channel.id, `bot? ${mention({ userId: bot.id } as Session, "Bot")}`);
    expect(bellRows(bot.id)).toEqual([]);
    await api(asha, "DELETE", `/messages/channels/${channel.id}/members/${bot.id}`);
  });

  test("one unread bell row per conversation; mail coalesced per recipient and conversation", async () => {
    const pair = await openDm(asha, [bo]);
    const before = bellRows(bo.userId).filter((row) => row.dedupe_key === `messages:c:${pair.id}` && row.read_at === null).length;
    expect(before).toBeLessThanOrEqual(1);
    for (let n = 0; n < 5; n += 1) await posts(asha, pair.id, `dm ${n} secretword${n}`);
    const rows = bellRows(bo.userId).filter((row) => row.dedupe_key === `messages:c:${pair.id}`);
    expect(rows.filter((row) => row.read_at === null)).toHaveLength(1);
    expect(rows.at(-1)!.title).toMatch(/ sent you a message$/);
    expect(rows.every((row) => !row.title.includes("secretword"))).toBe(true);
    const queued = mails(bo.userId).filter((row) => row.status === "queued" && row.coalesce_key.includes(pair.id));
    expect(queued).toHaveLength(1);
    expect(queued[0]!.category).toBe("messages");
    expect(queued[0]!.payload).not.toContain("secretword");
    expect(Object.keys(JSON.parse(queued[0]!.payload)).sort()).toEqual(["actorId", "channelId", "messageId", "reason"]);
    // The author is never notified of their own message.
    expect(bellRows(asha.userId).some((row) => row.dedupe_key === `messages:c:${pair.id}`)).toBe(false);
  });
});

describe("reading clears bell rows; mail is re-resolved at send (D1539)", () => {
  test("reading the conversation marks its bell row read; posting in it too", async () => {
    const pair = await openDm(cy, [bo]);
    const last = await posts(cy, pair.id, "read me");
    const unread = () => bellRows(bo.userId).filter((row) => row.dedupe_key === `messages:c:${pair.id}` && row.read_at === null);
    expect(unread()).toHaveLength(1);
    expect((await summary(bo, pair.id))!.mentionCount).toBe(1);
    expect((await api(bo, "GET", "/messages/unread")).body.mentions).toBeGreaterThanOrEqual(1);
    await api(bo, "POST", `/messages/channels/${pair.id}/read`, { seq: last.message.seq });
    expect(unread()).toHaveLength(0);
    expect((await summary(bo, pair.id))!.mentionCount).toBe(0);
    await posts(cy, pair.id, "again");
    expect(unread()).toHaveLength(1);
    await posts(bo, pair.id, "my answer");
    expect(unread()).toHaveLength(0);
  });

  test("resolve skips read, gone, and lost access; renders names only", async () => {
    const resolve = registeredMailTemplate(MESSAGES_MAIL_TEMPLATE)!.resolve!;
    const room = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${room.id}/members`, { userIds: [bo.userId] });
    const posted = await posts(asha, room.id, `${mention(bo, "Bo")} the launch code is hunter2`);
    const payload = { channelId: room.id, messageId: posted.message.id, actorId: asha.userId, reason: "mention" };
    const resolved = resolve(payload, recipient(bo), Date.now()) as { data: Json };
    expect(resolved.data).toMatchObject({ reason: "mention", where: `#${room.name}`, href: expect.stringContaining(posted.message.href) });
    const rendered = messagesMailTemplates[MESSAGES_MAIL_TEMPLATE]!.render(resolved.data as never, { instanceName: "Nook", tz: "UTC", unsubscribeHref: "https://nook.example/u" });
    expect(rendered.subject).toContain(`mentioned you in #${room.name}`);
    expect(`${rendered.subject} ${rendered.text} ${rendered.html}`).not.toContain("hunter2");
    // Read → skipped.
    await api(bo, "POST", `/messages/channels/${room.id}/read`, { seq: posted.message.seq });
    expect(resolve(payload, recipient(bo), Date.now())).toEqual({ skip: "empty" });
    // Lost access → skipped.
    await api(bo, "POST", `/messages/channels/${room.id}/unread`, { seq: posted.message.seq });
    expect("data" in resolve(payload, recipient(bo), Date.now())).toBe(true);
    await api(asha, "DELETE", `/messages/channels/${room.id}/members/${bo.userId}`);
    expect(resolve(payload, recipient(bo), Date.now())).toEqual({ skip: "access_lost" });
    // Gone → skipped.
    await api(asha, "DELETE", `/messages/messages/${posted.message.id}`);
    expect(resolve(payload, recipient(asha), Date.now())).toEqual({ skip: "empty" });
  });

  test("the messages category is on by default, listed with the others, and its switch is respected", () => {
    expect(MAIL_CATEGORIES).toContain("messages");
    const prefs = readEmailPrefs(outsider.userId);
    expect(prefs.categories.messages).toBe(true);
    expect(prefsAllow(prefs, "activity", "messages")).toBe(true);
    expect(prefsAllow({ ...prefs, categories: { ...prefs.categories, messages: false } }, "activity", "messages")).toBe(false);
  });

  test("the email preferences route accepts the messages switch", async () => {
    const current = await api(outsider, "GET", "/mail/settings");
    expect(current.status).toBe(200);
    const prefs = current.body.prefs as Json;
    expect(prefs.categories.messages).toBe(true);
    const saved = await api(outsider, "PUT", "/mail/settings", {
      enabled: prefs.enabled, categories: { ...prefs.categories, messages: false }, digest: prefs.digest, digestLocalTime: prefs.digestLocalTime,
      quietHours: prefs.quietStart && prefs.quietEnd ? { start: prefs.quietStart, end: prefs.quietEnd } : null, tz: prefs.tz, revision: prefs.revision
    });
    expect(saved.status).toBe(200);
    expect(readEmailPrefs(outsider.userId).categories.messages).toBe(false);
  });
});

describe("thread follows and unread (D1540, T768)", () => {
  test("root author, repliers, and people mentioned in the thread follow it; others are told; unread is each person's own", async () => {
    const root = await posts(asha, channel.id, "Question?");
    expect(root.message).toMatchObject({ following: false, threadUnread: 0 });
    const reply = await posts(bo, channel.id, `answer, cc ${mention(cy, "Cy")}`, { threadRootId: root.message.id });
    expect(reply.message).toMatchObject({ following: null, threadUnread: null });
    const followers = db.query("SELECT user_id, following FROM thread_follows WHERE root_id = ? ORDER BY user_id").all(root.message.id) as Array<{ user_id: string; following: number }>;
    expect(followers.map((row) => row.user_id).sort()).toEqual([asha.userId, bo.userId, cy.userId].sort());
    // The root's author is told about the reply (thread), Cy by the mention only.
    expect(bellRows(asha.userId).some((row) => row.topic === "messages.thread" && row.dedupe_key === `messages:t:${root.message.id}` && row.read_at === null)).toBe(true);
    expect(bellRows(cy.userId).filter((row) => row.dedupe_key === `messages:t:${root.message.id}`).map((row) => row.topic)).toEqual(["messages.mention"]);
    const view = async (session: Session) => (await api(session, "GET", `/messages/messages/${root.message.id}`)).body.message as Json;
    expect(await view(asha)).toMatchObject({ following: true, threadUnread: 1 });
    expect(await view(bo)).toMatchObject({ following: true, threadUnread: 0 });
    expect(await view(viewer)).toMatchObject({ following: false, threadUnread: 0 });
    // Reading the thread is your own; it reads the thread's bell row.
    const read = await api(asha, "POST", `/messages/messages/${root.message.id}/thread/read`, { seq: reply.message.seq });
    expect(read.body).toEqual({ threadRootId: root.message.id, following: true, threadUnread: 0, lastReadSeq: reply.message.seq });
    expect(bellRows(asha.userId).some((row) => row.dedupe_key === `messages:t:${root.message.id}` && row.read_at === null)).toBe(false);
    expect(await view(cy)).toMatchObject({ following: true, threadUnread: 1 });
    // Unfollow and follow (viewers too: read-only writes).
    expect((await api(viewer, "PUT", `/messages/messages/${root.message.id}/follow`, {})).body).toMatchObject({ following: true, threadUnread: 0 });
    expect((await api(cy, "DELETE", `/messages/messages/${root.message.id}/follow`)).body).toMatchObject({ following: false, threadUnread: 0 });
    await posts(bo, channel.id, "more", { threadRootId: root.message.id });
    expect(await view(cy)).toMatchObject({ following: false, threadUnread: 0 });
    expect(await view(viewer)).toMatchObject({ following: true, threadUnread: 1 });
    // An unfollow stands against a later mention; a reply follows again.
    await posts(bo, channel.id, `${mention(cy, "Cy")} again`, { threadRootId: root.message.id });
    expect((await view(cy)).following).toBe(false);
    await posts(cy, channel.id, "ok ok", { threadRootId: root.message.id });
    expect((await view(cy)).following).toBe(true);
    // A follow by id of a reply follows its thread; outsiders get 404.
    expect((await api(viewer, "PUT", `/messages/messages/${reply.message.id}/follow`, {})).body.threadRootId).toBe(root.message.id);
    expect((await api(outsider, "PUT", `/messages/messages/${root.message.id}/follow`, {})).status).toBe(404);
    // No payload ever carries someone else's follow or read position.
    const timeline = JSON.stringify((await api(viewer, "GET", `/messages/channels/${channel.id}/messages`)).body);
    expect(timeline).not.toContain("last_read_seq");
    expect(timeline).not.toContain(asha.userId + "\":{\"following");
  });

  test("Threads and Mentions views: newest first, paged, readable only", async () => {
    const room = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${room.id}/members`, { userIds: [bo.userId] });
    const roots: Json[] = [];
    for (let n = 0; n < 3; n += 1) {
      const root = await posts(bo, room.id, `topic ${n} ${mention(asha, "Asha")}`);
      await posts(asha, room.id, `reply ${n}`, { threadRootId: root.message.id });
      roots.push(root.message);
    }
    const threads = (await api(bo, "GET", "/messages/threads")).body as Json;
    const mine = threads.threads.filter((item: Json) => item.channel.id === room.id);
    expect(mine.map((item: Json) => item.root.id)).toEqual(roots.map((root) => root.id).reverse());
    expect(mine[0]).toMatchObject({ unread: 1, channel: { id: room.id, title: room.name, kind: "private" } });
    expect(mine[0].latestReplies.map((reply: Json) => reply.markdown)).toEqual(["reply 2"]);
    const mentions = (await api(asha, "GET", "/messages/mentions")).body as Json;
    expect(mentions.mentions.filter((item: Json) => item.channel.id === room.id).map((item: Json) => item.message.id)).toEqual(roots.map((root) => root.id).reverse());
    expect(mentions.mentions.every((item: Json) => item.message.mentions.me)).toBe(true);
    // Paging: a cursor gives the next page; a bad cursor is 400.
    expect((await api(asha, "GET", "/messages/mentions?cursor=abc")).status).toBe(400);
    expect((await api(asha, "GET", "/messages/threads?cursor=abc")).status).toBe(400);
    const second = (await api(asha, "GET", `/messages/mentions?cursor=${roots[1]!.seq}`)).body as Json;
    expect(second.mentions.map((item: Json) => item.message.id)).toContain(roots[0]!.id);
    expect(second.mentions.map((item: Json) => item.message.id)).not.toContain(roots[2]!.id);
    // Leaving the conversation removes it from both views.
    await api(bo, "POST", `/messages/channels/${room.id}/leave`, {});
    expect((await api(bo, "GET", "/messages/threads")).body.threads.some((item: Json) => item.channel.id === room.id)).toBe(false);
    await api(asha, "DELETE", `/messages/channels/${room.id}/members/${bo.userId}`);
  });
});

describe("T778 the unread summary and live badges (D1536, D1539)", () => {
  test("counts only, the caller's own: mentions plus unread DM messages", async () => {
    const fresh = await person("Men Fresh");
    expect((await api(fresh, "GET", "/messages/unread")).body).toEqual({ unreadChannels: 0, mentions: 0 });
    const pair = await openDm(asha, [fresh]);
    await posts(asha, pair.id, "one");
    await posts(asha, pair.id, "two");
    await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [fresh.userId] });
    await posts(asha, channel.id, `${mention(fresh, "F")} look`);
    const counts = (await api(fresh, "GET", "/messages/unread")).body;
    expect(counts).toEqual({ unreadChannels: 2, mentions: 3 });
    expect((await summary(fresh, pair.id))!.mentionCount).toBe(2);
    expect((await summary(fresh, channel.id))!.mentionCount).toBe(1);
  });

  test("the stream moves the badge for the mentioned person only", async () => {
    const restore = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 });
    const boStream = await openStream(bo);
    const cyStream = await openStream(cy);
    try {
      const posted = await posts(asha, channel.id, `${mention(bo, "Bo")} live`);
      const frame = await boStream.waitFor((item) => item.event === "read.updated" && item.data.channelId === channel.id && item.data.mentionCount > 0);
      expect(frame).not.toBeNull();
      expect(frame!.data.channel).toMatchObject({ id: channel.id, mentionCount: frame!.data.mentionCount });
      expect(await cyStream.waitFor((item) => item.event === "message.created" && item.data.messageId === posted.message.id)).not.toBeNull();
      await Bun.sleep(100);
      expect(cyStream.frames.some((item) => item.event === "read.updated" && item.data.channelId === channel.id)).toBe(false);
    } finally {
      await boStream.close();
      await cyStream.close();
      restore();
    }
  });
});

describe("the mention list (D1538, T776)", () => {
  test("members first, then (public channels, non-guests) people who could read it; people only", async () => {
    const open = await newChannel(asha);
    await api(asha, "POST", `/messages/channels/${open.id}/members`, { userIds: [bo.userId] });
    const list = (await api(asha, "GET", `/messages/channels/${open.id}/mentionable?q=Men%20O`)).body as Json;
    const firstOther = list.people.findIndex((p: Json) => !p.member);
    expect(list.people.slice(0, firstOther).every((p: Json) => p.member)).toBe(true);
    expect(list.people.some((p: Json) => p.id === outsider.userId && p.member === false)).toBe(true);
    expect(list.canMentionChannel).toBe(true);
    // A private channel lists members only.
    const closed = (await api(asha, "GET", `/messages/channels/${channel.id}/mentionable?q=Men`)).body as Json;
    expect(closed.people.every((p: Json) => p.member)).toBe(true);
    // A guest member of a public channel sees members only.
    const guest = await person("Men list guest", "guest");
    await api(asha, "POST", `/messages/channels/${open.id}/members`, { userIds: [guest.userId] });
    const asGuest = (await api(guest, "GET", `/messages/channels/${open.id}/mentionable?q=`)).body as Json;
    expect(asGuest.people.every((p: Json) => p.member)).toBe(true);
    expect((await api(outsider, "GET", `/messages/channels/${channel.id}/mentionable`)).status).toBe(404);
  });
});
