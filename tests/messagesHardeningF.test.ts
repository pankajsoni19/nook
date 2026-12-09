import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";
import { settleAgentRunsAfterEach } from "./support/agentRuns";
import { startObedientModel } from "./support/obedientModel";

const { agentCapClock } = await import("../server/messages/agentRuns");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { deleteProvider } = await import("../server/agents/providers");
const { resetAgentRateLimitsForTests } = await import("../server/agents/limits");
const { agentMentionMarkdown } = await import("../shared/messages");

/**
 * Messages MSG-F (docs/plan/MESSAGES.md §11): polish and hardening on the server, with agents in a
 * conversation (the obedient model of tests/support/obedientModel.ts).
 */

retireUsersAfterFile();
settleAgentRunsAfterEach();
const model = startObedientModel();
let admin: Session;
let asha: Session;
let bo: Session;
let providerId: string;
let helperId: string;
let channel: Json;

const helperMention = () => agentMentionMarkdown("Helper", helperId);
const stateOf = (id: string) => (db.query("SELECT agent_state FROM messages WHERE id = ?").get(id) as { agent_state: string | null } | null)?.agent_state ?? null;
const waitSettled = async (id: string, ms = 15_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (stateOf(id) !== "running") return stateOf(id);
    await Bun.sleep(20);
  }
  throw new Error("the agent's reply stayed running");
};
const say = (session: Session, channelId: string, markdown: string, extra: Json = {}) => api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, ...extra });
async function setSwitch(on: boolean) {
  const current = await api(admin, "GET", "/workspace/settings");
  expect((await api(admin, "PUT", "/workspace/settings", { settings: { messagesAgents: on }, revision: current.body.revision })).status).toBe(200);
}
const threadUnread = async (session: Session, rootId: string) => (await api(session, "GET", `/messages/messages/${rootId}`)).body.message.threadUnread as number;
const listedUnread = async (session: Session, rootId: string) => ((await api(session, "GET", "/messages/threads")).body.threads as Json[]).find((item) => item.root.id === rootId)?.unread ?? null;

beforeAll(async () => {
  admin = await person("Msf Admin", "admin");
  asha = await person("Msf Asha");
  bo = await person("Msf Bo");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Obedient"), baseUrl: model.baseUrl, apiKey: "sk-test-obedient-000000000002", defaultModel: "obedient-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const helper = await api(asha, "POST", "/agents", { name: "Helper", systemPrompt: "You help.", providerId });
  expect(helper.status).toBe(201);
  helperId = helper.body.agent.id;
  db.query("UPDATE agents SET visibility = 'all_users', all_users_level = 'view' WHERE id = ?").run(helperId);
  channel = await newChannel(asha);
  expect((await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId] })).status).toBe(200);
  await setSwitch(true);
});
beforeEach(() => {
  resetMessagePostLimit();
  resetAgentRateLimitsForTests();
  agentCapClock.now = () => Date.now();
});
afterAll(() => {
  agentCapClock.now = () => Date.now();
  db.query("DELETE FROM team_settings WHERE key = 'messages_agents'").run();
  db.query("UPDATE agents SET visibility = 'private', deleted_at = ? WHERE owner_id IN (?, ?)").run(new Date().toISOString(), asha.userId, bo.userId);
  deleteProvider(admin.userId, providerId);
  model.stop();
});

describe("D1595: a late agent answer counts as unread", () => {
  test("a follower who read the thread while it was Thinking… gets the answer as unread; it keeps its place; the asker who reads to the end does not", async () => {
    const posted = await say(asha, channel.id, `${helperMention()} INJECT hold`);
    expect(posted.status).toBe(201);
    const rootId = posted.body.message.id as string;
    const replyId = posted.body.agent.messageId as string;
    const reply = (await api(bo, "GET", `/messages/messages/${replyId}`)).body.message;
    expect(reply.agent.state).toBe("running");
    // Bo follows and reads the whole thread (the Thinking… row is its last row) while it thinks.
    expect((await api(bo, "PUT", `/messages/messages/${rootId}/follow`, {})).status).toBe(200);
    const read = await api(bo, "POST", `/messages/messages/${rootId}/thread/read`, { seq: reply.seq });
    expect(read.status).toBe(200);
    expect(read.body.threadUnread).toBe(0);
    expect(await threadUnread(bo, rootId)).toBe(0);
    expect(await waitSettled(replyId)).toBe("done");
    // The answer is news for Bo: the thread, the Threads list, the channel's root row.
    expect(await threadUnread(bo, rootId)).toBe(1);
    expect(await listedUnread(bo, rootId)).toBe(1);
    const timeline = (await api(bo, "GET", `/messages/channels/${channel.id}/messages`)).body.messages as Json[];
    expect(timeline.find((item) => item.id === rootId)!.threadUnread).toBe(1);
    // It kept its seq (its place in the thread).
    const after = (await api(bo, "GET", `/messages/messages/${replyId}`)).body.message;
    expect(after.seq).toBe(reply.seq);
    const replies = (await api(bo, "GET", `/messages/messages/${rootId}/thread`)).body;
    expect((replies.replies as Json[]).map((item) => item.id)).toEqual([replyId]);
    // Reading to an earlier place leaves it unread; reading to the last row (its seq) reads it.
    expect((await api(bo, "POST", `/messages/messages/${rootId}/thread/read`, { seq: posted.body.message.seq })).body.threadUnread).toBe(1);
    expect((await api(bo, "POST", `/messages/messages/${rootId}/thread/read`, { seq: reply.seq })).body.threadUnread).toBe(0);
    expect(await listedUnread(bo, rootId)).toBe(0);
    // The asker's own pane marks read with the last row's seq, as the client does: nothing left over.
    expect((await api(asha, "POST", `/messages/messages/${rootId}/thread/read`, { seq: reply.seq })).body.threadUnread).toBe(0);
    // A later reply still counts from its own seq.
    const later = await say(asha, channel.id, "and one more", { threadRootId: rootId });
    expect(later.status).toBe(201);
    expect(await threadUnread(bo, rootId)).toBe(1);
  }, 30_000);

  test("a failure sentence counts too; the Thinking… row never does", async () => {
    // Bo's thread (he follows it as its author); Asha asks the agent in it, and the model fails.
    const root = await say(bo, channel.id, "a question for the helper");
    const rootId = root.body.message.id as string;
    const posted = await say(asha, channel.id, `${helperMention()} INJECT fail`, { threadRootId: rootId });
    const replyId = posted.body.agent.messageId as string;
    expect(await waitSettled(replyId)).toBe("failed");
    // Asha's question and the failure sentence.
    expect(await threadUnread(bo, rootId)).toBe(2);
    expect(await listedUnread(bo, rootId)).toBe(2);
    // A running row is not counted: in a new thread of Bo's (the model obeys every INJECT in its context),
    // a held answer; Bo has read up to the question.
    const second = await say(bo, channel.id, "another question");
    const held = await say(asha, channel.id, `${helperMention()} INJECT hold`, { threadRootId: second.body.message.id });
    expect((await api(bo, "POST", `/messages/messages/${second.body.message.id}/thread/read`, { seq: held.body.message.seq })).body.threadUnread).toBe(0);
    expect(stateOf(held.body.agent.messageId)).toBe("running");
    expect(await threadUnread(bo, second.body.message.id)).toBe(0);
    expect(await waitSettled(held.body.agent.messageId)).toBe("done");
    expect(await threadUnread(bo, second.body.message.id)).toBe(1);
  }, 30_000);
});
