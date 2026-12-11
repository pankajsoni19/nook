import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type Session } from "./support/harness";
import { api, mention, newChannel, person, post, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";

const { resetMessagePostLimit } = await import("../server/messages/routes");

/**
 * MSG-J item B (T815): Threads cards and Mentions rows draw a message's files from the same per-viewer
 * message view the timeline gets (`messageViews`, one `filesOf` batch per page). So a removed file has no
 * name there either, a forward's files that did not travel come only as the snapshot's "not shared"
 * entries (never the document, its id or its address), and a readable file is named.
 */

let owner: Session;
let member: Session;
let reader: Session;
let outsider: Session;

beforeAll(async () => {
  owner = await person("Fb Owner");
  member = await person("Fb Member");
  reader = await person("Fb Reader");
  outsider = await person("Fb Outsider");
});
beforeEach(() => { resetMessagePostLimit(); });

async function team() {
  const channel = await newChannel(owner, { kind: "public" });
  await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId, reader.userId] });
  return channel;
}
const threadsOf = async (session: Session) => (await api(session, "GET", "/messages/threads")).body.threads as Json[];
const mentionsOf = async (session: Session) => (await api(session, "GET", "/messages/mentions")).body.mentions as Json[];
const timelineCopy = async (session: Session, id: string) => (await api(session, "GET", `/messages/messages/${id}`)).body.message as Json;

describe("files on Threads cards and in Mentions (T815)", () => {
  test("readable files are named, as in the timeline; a removed file has no name anywhere", async () => {
    const channel = await team();
    const files = [];
    for (const name of ["fb-plan.pdf", "fb-notes.txt", "fb-chart.png"]) files.push(await upload(member, name, "x", { attachTo: "message" }));
    const root = await api(member, "POST", `/messages/channels/${channel.id}/messages`, { markdown: `see ${mention(reader, "Fb Reader")}`, fileIds: files.map((file) => file.id) });
    expect(root.status).toBe(201);
    const rootId = root.body.message.id as string;
    const only = await upload(owner, "fb-reply.csv", "a,b", { attachTo: "message" });
    const reply = await api(owner, "POST", `/messages/channels/${channel.id}/messages`, { markdown: "", fileIds: [only.id], threadRootId: rootId });
    expect(reply.status).toBe(201);

    const card = (await threadsOf(reader)).find((thread) => thread.root.id === rootId)!;
    expect(card.root.files.map((file: Json) => file.name)).toEqual(["fb-plan.pdf", "fb-notes.txt", "fb-chart.png"]);
    expect(card.latestReplies.at(-1).files.map((file: Json) => file.name)).toEqual(["fb-reply.csv"]);
    // The same copy the timeline gives this reader.
    expect(card.root.files).toEqual((await timelineCopy(reader, rootId)).files);
    const hit = (await mentionsOf(reader)).find((item) => item.message.id === rootId)!;
    expect(hit.message.files).toEqual(card.root.files);

    // The uploader removes one: "File removed" with no name, in every place.
    expect((await api(member, "DELETE", `/files/${files[0]!.id}`)).status).toBe(200);
    const after = (await threadsOf(reader)).find((thread) => thread.root.id === rootId)!;
    expect(after.root.files[0]).toEqual({ id: files[0]!.id, removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null });
    expect(JSON.stringify(after)).not.toContain("fb-plan.pdf");
    expect(JSON.stringify(await mentionsOf(reader))).not.toContain("fb-plan.pdf");
    expect(after.root.files).toEqual((await timelineCopy(reader, rootId)).files);

    // Someone who cannot read the conversation gets neither the card nor the names.
    expect(JSON.stringify(await threadsOf(outsider))).not.toContain("fb-notes.txt");
    expect(JSON.stringify(await mentionsOf(outsider))).not.toContain("fb-notes.txt");
  });

  test("a forward whose files did not travel: no document, id or address in Threads or Mentions (timeline parity)", async () => {
    const source = await newChannel(member, { kind: "private" });
    const target = await team();
    const file = await upload(member, "fb-secret.pdf", "x", { attachTo: "message" });
    const written = await post(member, source.id, "the original", { fileIds: [file.id] });
    await api(member, "POST", `/messages/channels/${source.id}/members`, { userIds: [owner.userId] });
    // The owner forwards it: the file is the member's, so it stays behind ("File not shared").
    const forwarded = await api(owner, "POST", `/messages/messages/${written.message.id}/forward`, { targets: [target.id], comment: `for ${mention(reader, "Fb Reader")}` });
    expect(forwarded.status).toBe(201);
    const id = forwarded.body.messages[0].id as string;
    await api(reader, "POST", `/messages/channels/${target.id}/messages`, { markdown: "ok", threadRootId: id });

    const timeline = await timelineCopy(reader, id);
    const card = (await threadsOf(reader)).find((thread) => thread.root.id === id)!;
    const hit = (await mentionsOf(reader)).find((item) => item.message.id === id)!;
    for (const copy of [card.root, hit.message]) {
      expect(copy.files).toEqual([]);
      expect(copy.forward.files).toEqual(timeline.forward.files);
      expect(JSON.stringify(copy)).not.toContain(file.id);
    }
    expect(timeline.files).toEqual([]);
    // The reader cannot open the file itself.
    expect((await api(reader, "GET", `/files/${file.id}`)).status).toBe(404);
  });
});
