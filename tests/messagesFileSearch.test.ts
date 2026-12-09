import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Session } from "./support/harness";
import { api, newChannel, person, type Json } from "./support/messagesKit";
import { upload } from "./support/attachments";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetMessageSearchLimit } = await import("../server/messages/search");

/**
 * T806 (docs/plan/MESSAGES.md §11.3): a message's file names are found with its text, at once on a
 * post, an edit and a file change; never by someone who cannot read the message; never the names of a
 * forward's files that did not travel ("File not shared"); and a deleted message's or a removed file's
 * name leaves the index.
 */

let alice: Session;
let bob: Session;
let carol: Session;
let room: Json;
let open: Json;
const tag = `fs${Math.random().toString(36).slice(2, 6)}`;

const search = async (session: Session, q: string) => {
  const found = await api(session, "GET", `/messages/search?${new URLSearchParams({ q })}`);
  expect(found.status).toBe(200);
  return found.body.hits as Json[];
};
const ids = (hits: Json[]) => hits.map((hit) => hit.message.id);
async function postFile(session: Session, channelId: string, markdown: string, name: string) {
  const uploaded = await upload(session, name, "contents", { attachTo: "message" });
  expect(uploaded.status).toBe(201);
  const posted = await api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, fileIds: [uploaded.id] });
  expect(posted.status).toBe(201);
  return { messageId: posted.body.message.id as string, documentId: uploaded.id };
}

beforeAll(async () => {
  alice = await person("Fs Alice");
  bob = await person("Fs Bob");
  carol = await person("Fs Carol");
  room = await newChannel(alice, { kind: "private" });
  await api(alice, "POST", `/messages/channels/${room.id}/members`, { userIds: [bob.userId] });
  open = await newChannel(bob);
  await api(bob, "POST", `/messages/channels/${open.id}/members`, { userIds: [carol.userId] });
});
beforeEach(() => { resetMessagePostLimit(); resetMessageSearchLimit(); });

describe("T806 file names in search", () => {
  test("a file-only message is found by its file's name by readers, never by someone who cannot read it; the hit shows the name", async () => {
    const { messageId } = await postFile(alice, room.id, "", `${tag}-zebra-report.txt`);
    const found = await search(bob, `${tag} zebra`);
    expect(ids(found)).toEqual([messageId]);
    expect(found[0]!.snippet).toContain("zebra");
    expect(found[0]!.files.items[0].name).toBe(`${tag}-zebra-report.txt`);
    expect(await search(carol, `${tag} zebra`)).toEqual([]);
    expect(await search(carol, `${tag}-zebra-report`)).toEqual([]);
  });

  test("text and names together; an edit removing the file drops its name at once; a deleted message leaves the index", async () => {
    const { messageId } = await postFile(alice, room.id, `plans for ${tag}`, `${tag}-kiwi-plan.txt`);
    expect(ids(await search(bob, `${tag} kiwi`))).toEqual([messageId]);
    expect(ids(await search(bob, `plans kiwi ${tag}`))).toEqual([messageId]);
    const file = (await api(alice, "GET", `/messages/messages/${messageId}`)).body.message.files[0].id as string;
    expect((await api(alice, "PATCH", `/messages/messages/${messageId}`, { markdown: `plans for ${tag}`, removeFileIds: [file] })).status).toBe(200);
    expect(await search(bob, `${tag} kiwi`)).toEqual([]);
    expect(ids(await search(bob, `plans ${tag}`))).toEqual([messageId]);
    const second = await postFile(alice, room.id, "", `${tag}-lemon.txt`);
    expect(ids(await search(bob, `${tag} lemon`))).toEqual([second.messageId]);
    expect((await api(alice, "DELETE", `/messages/messages/${second.messageId}`)).status).toBe(200);
    expect(await search(bob, `${tag} lemon`)).toEqual([]);
  });

  test("a rename in Files follows at once; a file binned in Files ('File removed') leaves the index", async () => {
    const { messageId, documentId } = await postFile(alice, room.id, "", `${tag}-plum.txt`);
    expect(ids(await search(bob, `${tag} plum`))).toEqual([messageId]);
    expect((await api(alice, "PATCH", `/files/${documentId}`, { name: `${tag}-apricot.txt` })).status).toBe(200);
    expect(await search(bob, `${tag} plum`)).toEqual([]);
    expect(ids(await search(bob, `${tag} apricot`))).toEqual([messageId]);
    expect((await api(alice, "DELETE", `/files/${documentId}`)).status).toBe(200);
    expect((await api(bob, "GET", `/messages/messages/${messageId}`)).body.message.files[0].removed).toBe(true);
    expect(await search(bob, `${tag} apricot`)).toEqual([]);
  });

  test("a forward's files that did not travel ('File not shared') are not indexed where it was forwarded", async () => {
    const { messageId } = await postFile(alice, room.id, `mango ${tag}`, `${tag}-mango-secret.txt`);
    // Bob forwards Alice's message to a channel Carol reads: the file is Alice's, so it does not travel.
    const forwarded = await api(bob, "POST", `/messages/messages/${messageId}/forward`, { targets: [open.id] });
    expect(forwarded.status).toBe(201);
    const copy = forwarded.body.messages[0];
    expect(copy.files ?? []).toEqual([]);
    expect(JSON.stringify(copy.forward)).toContain("mango-secret");
    // Carol finds the forward by its text, never by the file name.
    expect(ids(await search(carol, `mango ${tag}`))).toEqual([copy.id]);
    expect(await search(carol, `${tag} secret`)).toEqual([]);
    // Bob reads both: the original by its name, the forward by its text only.
    expect(ids(await search(bob, `${tag} secret`))).toEqual([messageId]);
  });
});
