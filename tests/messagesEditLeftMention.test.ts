import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bellRows, mention, newChannel, person, post, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { resetMessagePostLimit } = await import("../server/messages/routes");

/**
 * MSG-K (D1623): an inline edit of a message whose mention targets have gone since: Bo left the
 * conversation, Cy left the workspace (blocked). The edit saves with the text as written, nobody is
 * notified again, there is no error (Bo is offered as "not in this conversation", as for any mention of a
 * non-member; Cy, who can no longer be added, is not), the mention records follow who the mention reaches
 * now (neither), and the view's map leaves Bo out so his chip shows the stored label, while Cy's shows
 * her current name.
 */

retireUsersAfterFile();
let asha: Session;
let bo: Session;
let cy: Session;
let channel: Json;
const mentioned = (id: string) => (db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(id) as Array<{ user_id: string }>).map((row) => row.user_id).sort();

beforeAll(async () => {
  await person("El Admin", "admin");
  asha = await person("El Asha");
  bo = await person("El Bo");
  cy = await person("El Cy");
  channel = await newChannel(asha);
  expect((await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId, cy.userId] })).status).toBe(200);
});

describe("an inline edit when a mention's target has left", () => {
  test("saves as written, notifies nobody again, no error; the chips fall back to the stored label", async () => {
    resetMessagePostLimit();
    const text = `hi ${mention(bo, "Bo Label")} and ${mention(cy, "Cy Label")}`;
    const posted = await post(asha, channel.id, text);
    const id = posted.message.id as string;
    expect(mentioned(id)).toEqual([bo.userId, cy.userId].sort());
    expect((await api(asha, "DELETE", `/messages/channels/${channel.id}/members/${bo.userId}`)).status).toBe(200);
    db.query("UPDATE users SET disabled_at = ? WHERE id = ?").run(new Date().toISOString(), cy.userId);
    try {
      const bells = [bellRows(bo.userId).length, bellRows(cy.userId).length];
      const edited = await api(asha, "PATCH", `/messages/messages/${id}`, { markdown: `${text} (edited)` });
      expect(edited.status).toBe(200);
      expect(edited.body.warnings).toEqual([]);
      expect((edited.body.notInChannel as Json[]).map((item) => item.id)).toEqual([bo.userId]);
      expect(edited.body.message.markdown).toBe(`${text} (edited)`);
      expect([bellRows(bo.userId).length, bellRows(cy.userId).length]).toEqual(bells);
      expect(mentioned(id)).toEqual([]);
      const view = (await api(asha, "GET", `/messages/messages/${id}`)).body.message as Json;
      expect(view.markdown).toBe(`${text} (edited)`);
      expect(view.mentions.users[bo.userId]).toBeUndefined();
      expect(view.mentions.users[cy.userId]).toMatch(/^El Cy /);
      expect(view.mentions.me).toBe(false);
      // A second edit that drops the words around them changes nothing more.
      const again = await api(asha, "PATCH", `/messages/messages/${id}`, { markdown: text });
      expect(again.status).toBe(200);
      expect([bellRows(bo.userId).length, bellRows(cy.userId).length]).toEqual(bells);
    } finally {
      db.query("UPDATE users SET disabled_at = NULL WHERE id = ?").run(cy.userId);
    }
  });
});
