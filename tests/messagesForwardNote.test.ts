import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, channelMention, newChannel, person, post } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");

/**
 * MSG-J item A (D1620): a forward's note is posted in each TARGET conversation with that conversation's
 * mention rules, so the stored `@[channel](channel:<target id>)` in a note notifies the target's members
 * (and only then: a plain "@channel" or another conversation's id is text). This is why the forward
 * dialog asks the same "Notify all N people?" question as the message box.
 */

let owner: Session;
let member: Session;
let reader: Session;

const mentionRows = (messageId: string) => (db.query("SELECT user_id, kind FROM message_mentions WHERE message_id = ? ORDER BY user_id").all(messageId) as Array<{ user_id: string; kind: string }>);

beforeAll(async () => {
  owner = await person("Fn Owner");
  member = await person("Fn Member");
  reader = await person("Fn Reader");
});
beforeEach(() => { resetMessagePostLimit(); });

async function team() {
  const channel = await newChannel(owner, { kind: "public" });
  await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, reader.userId] });
  return channel;
}

describe("a forward's note counts mentions for the target conversation", () => {
  test("the stored @channel of the target notifies its members", async () => {
    const source = await team();
    const target = await team();
    const written = await post(member, source.id, "the original");
    const forwarded = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id], comment: `look ${channelMention(target.id)}` });
    expect(forwarded.status).toBe(201);
    const id = forwarded.body.messages[0].id as string;
    expect(mentionRows(id)).toEqual([member.userId, reader.userId].sort().map((user_id) => ({ user_id, kind: "channel" })));
    // As the member reads it: an @channel that names them.
    const asMember = (await api(member, "GET", `/messages/messages/${id}`)).body.message;
    expect(asMember.mentions.channel).toBe(true);
  });

  test("a plain @channel, or the source conversation's id, notifies nobody", async () => {
    const source = await team();
    const target = await team();
    const written = await post(member, source.id, "the original");
    const plain = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id], comment: "look @channel" });
    expect(mentionRows(plain.body.messages[0].id)).toEqual([]);
    const other = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id], comment: `look ${channelMention(source.id)}` });
    expect(mentionRows(other.body.messages[0].id)).toEqual([]);
  });

  test("with two targets, each counts only its own id", async () => {
    const source = await team();
    const first = await team();
    const second = await team();
    const written = await post(member, source.id, "the original");
    const forwarded = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [first.id, second.id], comment: `look ${channelMention(first.id)}` });
    const [one, two] = forwarded.body.messages as Array<{ id: string; channelId: string }>;
    const byChannel = new Map([[one!.channelId, one!.id], [two!.channelId, two!.id]]);
    expect(mentionRows(byChannel.get(first.id)!).length).toBe(2);
    expect(mentionRows(byChannel.get(second.id)!)).toEqual([]);
  });
});
