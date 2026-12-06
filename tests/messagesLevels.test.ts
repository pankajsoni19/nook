import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bellRows, channelMention, mention, newChannel, openDm, person, post, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { levelAllows } = await import("../server/messages/notifications");

/**
 * Messages MSG-C: notification level per conversation and mute (docs/plan/MESSAGES.md §8.5, D1557,
 * T786). Channels default to Mentions, DMs to All; "All" notifies every new timeline message; "Nothing"
 * and Mute stop every notification, `@channel` and direct mentions included, whether the message comes
 * from the web app, an edit, or a key; Mute also takes the conversation's bold and badges away, except
 * that a direct @mention still counts.
 */

let author: Session;
let reader: Session;
let other: Session;

const setLevel = (session: Session, channelId: string, patch: Json) => api(session, "PATCH", `/messages/channels/${channelId}/membership`, patch);
const bells = (session: Session, channelId: string) => bellRows(session.userId).filter((row) => row.href.includes(channelId.slice(0, 0)) && (row.dedupe_key.endsWith(channelId) || row.dedupe_key.startsWith("messages:t:")));
const summaryOf = async (session: Session, channelId: string) => (await api(session, "GET", "/messages/bootstrap")).body.channels.find((item: Json) => item.id === channelId) as Json;
const clearBells = (session: Session) => db.query("DELETE FROM notifications WHERE user_id = ? AND module = 'messages'").run(session.userId);

beforeAll(async () => {
  author = await person("Lv Author");
  reader = await person("Lv Reader");
  other = await person("Lv Other");
});
beforeEach(() => { resetMessagePostLimit(); resetMcpLimits(); clearBells(reader); });

async function channelWithReader() {
  const channel = await newChannel(author);
  await api(author, "POST", `/messages/channels/${channel.id}/members`, { userIds: [reader.userId, other.userId] });
  return channel;
}

describe("T786 levels", () => {
  test("the rule table", () => {
    const table = (["all", "mentions", "none"] as const).flatMap((level) => [false, true].map((muted) =>
      [level, muted, (["mention", "channel", "thread", "dm", "message"] as const).filter((reason) => levelAllows({ level, muted }, reason)).join(",")]));
    expect(table).toEqual([
      ["all", false, "mention,channel,thread,dm,message"], ["all", true, ""],
      ["mentions", false, "mention,channel,thread"], ["mentions", true, ""],
      ["none", false, ""], ["none", true, ""]
    ]);
  });

  test("channels: Mentions by default; All tells every new message (topic messages.message); thread-only replies are not 'every message'", async () => {
    const channel = await channelWithReader();
    await post(author, channel.id, "plain words");
    expect(bells(reader, channel.id)).toEqual([]);
    await setLevel(reader, channel.id, { notify: "all" });
    await post(author, channel.id, "plain again");
    expect(bellRows(reader.userId).filter((row) => row.dedupe_key === `messages:c:${channel.id}`)).toEqual([expect.objectContaining({ topic: "messages.message", title: expect.stringContaining(`posted in #${channel.name}`) })]);
    clearBells(reader);
    const root = await post(other, channel.id, "a thread");
    clearBells(reader);
    await post(author, channel.id, "a reply kept in the thread", { threadRootId: root.message.id });
    expect(bellRows(reader.userId)).toEqual([]);
  });

  test("Nothing: no bell for a mention, @channel, a followed thread, an edit adding a mention, or a key's post; counts still show", async () => {
    const channel = await channelWithReader();
    await setLevel(reader, channel.id, { notify: "none" });
    await post(author, channel.id, `hi ${mention(reader, "Lv Reader")}`);
    await post(author, channel.id, `all ${channelMention(channel.id)}`);
    const root = await post(reader, channel.id, "my thread");
    await post(author, channel.id, "reply", { threadRootId: root.message.id });
    const plain = await post(author, channel.id, "plain");
    await api(author, "PATCH", `/messages/messages/${plain.message.id}`, { markdown: `now ${mention(reader, "Lv Reader")}` });
    const key = createApiKey(author.userId, { name: "lv", surfaces: "both", expiresInDays: 30, grants: [{ module: "messages", permission: "write", resourceKind: null, resourceId: null }] });
    const viaKey = await invokeMcpToolForTests("post_message", { channelId: channel.id, text: `key ${mention(reader, "Lv Reader")}` }, key.id) as Json;
    expect(viaKey.isError).toBeFalsy();
    expect(bellRows(reader.userId)).toEqual([]);
    expect(db.query("SELECT COUNT(*) AS n FROM mail_outbox WHERE user_id = ? AND template = 'messages.unread' AND payload LIKE ?").get(reader.userId, `%${channel.id}%`)).toEqual({ n: 0 });
    // (Posting "my thread" read the first two; the edit's and the key's mentions are unread.)
    expect((await summaryOf(reader, channel.id)).mentionCount).toBe(2);
  });

  test("Mute: no notifications at all; not bold; only direct @mentions count (Slack), in channels and in DMs; /unread agrees", async () => {
    const channel = await channelWithReader();
    await setLevel(reader, channel.id, { muted: true, notify: "all" });
    await post(author, channel.id, "plain");
    await post(author, channel.id, `all ${channelMention(channel.id)}`);
    await post(author, channel.id, `you ${mention(reader, "Lv Reader")}`);
    expect(bellRows(reader.userId)).toEqual([]);
    expect(await summaryOf(reader, channel.id)).toMatchObject({ unread: false, mentionCount: 1, muted: true });
    const dm = await openDm(author, [reader]);
    await post(author, dm.id, "dm one");
    expect(bellRows(reader.userId).map((row) => row.topic)).toEqual(["messages.dm"]);
    clearBells(reader);
    await setLevel(reader, dm.id, { muted: true });
    await post(author, dm.id, "dm two");
    await post(author, dm.id, `dm mention ${mention(reader, "Lv Reader")}`);
    expect(bellRows(reader.userId)).toEqual([]);
    expect(await summaryOf(reader, dm.id)).toMatchObject({ unread: false, mentionCount: 1 });
    const counts = (await api(reader, "GET", "/messages/unread")).body;
    await setLevel(reader, dm.id, { muted: false });
    const unmuted = (await api(reader, "GET", "/messages/unread")).body;
    expect(unmuted.mentions).toBe(counts.mentions + 2);
    // A DM set to Mentions: a plain message tells nobody.
    clearBells(reader);
    await setLevel(reader, dm.id, { notify: "mentions" });
    await post(author, dm.id, "plain dm");
    expect(bellRows(reader.userId)).toEqual([]);
  });
});
