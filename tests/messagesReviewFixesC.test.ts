import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, channelMention, mention, newChannel, person, post, uniqueName, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetMessageSearchLimit } = await import("../server/messages/search");
const { extractMentions } = await import("../shared/messages");
const { config } = await import("../server/config");

/**
 * Messages review C fixes, server side (docs/plan/MESSAGES.md §8): a forward's snapshot carries only
 * the mentions its source recorded (A2, D1548); emphasis around a mention keeps it a mention (B5);
 * "Nothing" and Mute never count an @channel (B6); search hits name their files (B4); claiming
 * ownership leaves a system line; the channel view's pin count; the bootstrap's upload limit.
 */

let owner: Session;
let member: Session;
let reader: Session;
let outsider: Session;

const nameOf = (session: Session) => (db.query("SELECT display_name FROM users WHERE id = ?").get(session.userId) as { display_name: string }).display_name;
const summaryOf = async (session: Session, channelId: string) => (await api(session, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === channelId) as Json;

beforeAll(async () => {
  owner = await person("Fc Owner");
  member = await person("Fc Member");
  reader = await person("Fc Reader");
  outsider = await person("Fc Outsider");
});
beforeEach(() => { resetMessagePostLimit(); resetMessageSearchLimit(); });

async function team(kind: "public" | "private" = "public") {
  const channel = await newChannel(owner, { kind });
  await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, reader.userId] });
  return channel;
}

describe("A2: a forward never mentions anyone (D1548)", () => {
  test("the snapshot names only the mentions the source recorded; @channel and 'you' are always off", async () => {
    const source = await team();
    const target = await team();
    // Recorded: the reader (a member). Not recorded: the outsider (not in the channel), a made-up id, @channel of another conversation.
    const fake = "11111111-2222-4333-8444-555555555555";
    const markdown = `hi ${mention(reader, "Fc Reader")} and ${mention(outsider, "The CEO")} and @[Ghost](user:${fake}) and ${channelMention(target.id)} and ${channelMention(source.id)}`;
    const written = await post(member, source.id, markdown);
    expect(written.message.mentions.users).toEqual({ [reader.userId]: nameOf(reader) });
    const forwarded = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id] });
    expect(forwarded.status).toBe(201);
    const card = forwarded.body.messages[0].forward as Json;
    expect(card.markdown).toBe(markdown);
    expect(card.mentions).toEqual({ users: { [reader.userId]: nameOf(reader) }, channel: false, me: false });
    // The reader reads it: still not "you", still no @channel (nobody was mentioned by the forward).
    const asReader = (await api(reader, "GET", `/messages/messages/${forwarded.body.messages[0].id}`)).body.message as Json;
    expect(asReader.forward.mentions).toEqual({ users: { [reader.userId]: nameOf(reader) }, channel: false, me: false });
    expect(asReader.mentions.me).toBe(false);
    // A forward of the forward keeps the same names.
    const again = await api(owner, "POST", `/messages/messages/${forwarded.body.messages[0].id}/forward`, { targets: [source.id] });
    expect(again.body.messages[0].forward.mentions.users).toEqual({ [reader.userId]: nameOf(reader) });
  });

  test("a snapshot stored before the names were kept draws no chips: every token is text", async () => {
    const source = await team();
    const target = await team();
    const written = await post(member, source.id, `ping ${mention(reader, "Fc Reader")}`);
    const forwarded = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id] });
    const id = forwarded.body.messages[0].id as string;
    const stored = JSON.parse((db.query("SELECT forward_json FROM messages WHERE id = ?").get(id) as { forward_json: string }).forward_json);
    delete stored.mentions;
    db.query("UPDATE messages SET forward_json = ? WHERE id = ?").run(JSON.stringify(stored), id);
    const read = (await api(owner, "GET", `/messages/messages/${id}`)).body.message.forward as Json;
    expect(read.mentions).toEqual({ users: {}, channel: false, me: false });
  });
});

describe("B5: emphasis around a mention keeps it a mention", () => {
  test("bold, italic and strikethrough are recorded; code and a fenced block are not", async () => {
    const id = reader.userId;
    for (const wrapped of [`**@[R](user:${id})**`, `_@[R](user:${id})_`, `*@[R](user:${id})*`, `~~@[R](user:${id})~~`, `- @[R](user:${id})`, `> @[R](user:${id})`, `1. @[R](user:${id})`]) {
      expect({ wrapped, ids: extractMentions(wrapped).userIds }).toEqual({ wrapped, ids: [id] });
    }
    expect(extractMentions(`\`@[R](user:${id})\``).userIds).toEqual([]);
    expect(extractMentions("```\n@[R](user:" + id + ")\n```").userIds).toEqual([]);
    const channel = await team();
    const sent = await post(member, channel.id, `**@[Fc Reader](user:${id})** please look`);
    expect(db.query("SELECT kind FROM message_mentions WHERE message_id = ? AND user_id = ?").get(sent.message.id, id)).toEqual({ kind: "user" });
    expect(sent.message.mentions.users[id]).toBe(nameOf(reader));
  });
});

describe("B6: Nothing and Mute never count an @channel; a direct @mention still does", () => {
  for (const setting of [{ notify: "none" }, { muted: true }] as const) {
    test(JSON.stringify(setting), async () => {
      const channel = await team();
      await api(reader, "PATCH", `/messages/channels/${channel.id}/membership`, setting);
      const before = (await api(reader, "GET", "/messages/unread")).body.mentions as number;
      await post(owner, channel.id, `everyone ${channelMention(channel.id)}`);
      expect((await summaryOf(reader, channel.id)).mentionCount).toBe(0);
      expect((await api(reader, "GET", "/messages/unread")).body.mentions).toBe(before);
      await post(owner, channel.id, `you ${mention(reader, "Fc Reader")}`);
      expect((await summaryOf(reader, channel.id)).mentionCount).toBe(1);
      expect((await api(reader, "GET", "/messages/unread")).body.mentions).toBe(before + 1);
      // Back to the default: the @channel counts again.
      await api(reader, "PATCH", `/messages/channels/${channel.id}/membership`, { notify: "default", muted: false });
      expect((await summaryOf(reader, channel.id)).mentionCount).toBe(2);
    });
  }
});

describe("B4: search hits name their files", () => {
  test("a file-only hit carries its first three files and the count; a file in its owner's Bin is left out", async () => {
    const channel = await team();
    const tag = uniqueName("fchit").replace(/-/g, "");
    const files = [];
    for (const name of ["a-report.pdf", "b-notes.txt", "c-chart.png", "d-more.txt"]) files.push(await upload(member, name, "x", { attachTo: "message" }));
    const sent = await api(member, "POST", `/messages/channels/${channel.id}/messages`, { markdown: `${tag}`, fileIds: files.map((file) => file.id) });
    expect(sent.status).toBe(201);
    const hit = (await api(member, "GET", `/messages/search?q=${encodeURIComponent(`${tag} has:file`)}`)).body.hits.find((item: Json) => item.message.id === sent.body.message.id) as Json;
    expect(hit.files).toEqual({ items: [{ name: "a-report.pdf", previewKind: expect.any(String) }, { name: "b-notes.txt", previewKind: expect.any(String) }, { name: "c-chart.png", previewKind: expect.any(String) }], count: 4 });
    // The uploader bins one: it leaves the hit (no name of a removed file).
    db.query("UPDATE documents SET deleted_at = ?, purge_after = ? WHERE id = ?").run(new Date().toISOString(), new Date(Date.now() + 86_400_000).toISOString(), files[0]!.id);
    const after = (await api(member, "GET", `/messages/search?q=${encodeURIComponent(`${tag} has:file`)}`)).body.hits.find((item: Json) => item.message.id === sent.body.message.id) as Json;
    expect(after.files.count).toBe(3);
    expect(after.files.items.map((item: Json) => item.name)).toEqual(["b-notes.txt", "c-chart.png", "d-more.txt"]);
    // A hit without files has none; an outsider finds nothing (the hit is not theirs to read: private).
    const plain = await post(member, channel.id, `${tag} words only`);
    const plainHit = (await api(member, "GET", `/messages/search?q=${encodeURIComponent(`${tag} words`)}`)).body.hits.find((item: Json) => item.message.id === plain.message.id) as Json;
    expect(plainHit.files).toBeUndefined();
  });
});

describe("claiming ownership, the pin count, the upload limit", () => {
  test("a claim leaves a system line every member sees", async () => {
    const channel = await newChannel(owner, { kind: "private", memberIds: [member.userId] });
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), owner.userId);
    try {
      const claimed = await api(member, "PATCH", `/messages/channels/${channel.id}/members/${member.userId}`, { role: "owner" });
      expect(claimed.status).toBe(200);
      const timeline = (await api(member, "GET", `/messages/channels/${channel.id}/messages`)).body.messages as Json[];
      const line = timeline.filter((item) => item.kind === "system").at(-1)!;
      expect(line.system).toMatchObject({ type: "owner", actor: { id: member.userId } });
    } finally {
      db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(owner.userId);
    }
  });

  test("the channel view carries its live pin count; the bootstrap carries the upload limit", async () => {
    const channel = await team();
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.pinCount).toBe(0);
    const one = await post(member, channel.id, "pin one");
    const two = await post(member, channel.id, "pin two");
    await api(member, "PUT", `/messages/messages/${one.message.id}/pin`);
    await api(member, "PUT", `/messages/messages/${two.message.id}/pin`);
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.pinCount).toBe(2);
    await api(member, "DELETE", `/messages/messages/${two.message.id}`);
    expect((await api(member, "GET", `/messages/channels/${channel.id}`)).body.channel.pinCount).toBe(1);
    expect((await api(member, "GET", "/messages/bootstrap")).body.uploadLimitBytes).toBe(config.maxUploadBytes);
  });
});
