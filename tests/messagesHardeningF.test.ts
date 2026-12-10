import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";
import { settleAgentRunsAfterEach } from "./support/agentRuns";
import { startObedientModel } from "./support/obedientModel";

const agentRunsModule = await import("../server/messages/agentRuns");
const { agentCapClock } = agentRunsModule;
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { deleteProvider } = await import("../server/agents/providers");
const { resetAgentRateLimitsForTests } = await import("../server/agents/limits");
const { AGENT_REFUSAL_TEXT, MESSAGE_LIMITS, agentMentionMarkdown, agentRefusalText } = await import("../shared/messages");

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

describe("limit wording: the wait from the limiter's own state", () => {
  const { slidingWaitMs } = agentRunsModule;
  /** chargeRateWindows' estimate at `t` for a window last written at `windowStart` with these counts (no charges since). */
  const estimateAt = (windowMs: number, windowStart: number, count: number, previous: number, t: number) => {
    const start = Math.floor(t / windowMs) * windowMs;
    const [c, p] = start === windowStart ? [count, previous] : start === windowStart + windowMs ? [0, count] : [0, 0];
    return p * (1 - (t - start) / windowMs) + c;
  };

  test("slidingWaitMs is the first moment one more run fits (random states, minute and hour windows)", () => {
    let seed = 7;
    const random = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
    for (let index = 0; index < 2_000; index += 1) {
      const windowMs = index % 2 ? 60_000 : 3_600_000;
      const limit = 1 + Math.floor(random() * 8);
      const windowStart = 1_000 * windowMs;
      const count = Math.floor(random() * (limit + 1));
      const previous = Math.floor(random() * (limit + 2));
      const at = windowStart + Math.floor(random() * windowMs);
      const wait = slidingWaitMs(limit, windowMs, windowStart, count, previous, at);
      const fits = (t: number) => estimateAt(windowMs, windowStart, count, previous, t) + 1 <= limit + 1e-9;
      expect(fits(at + wait)).toBe(true);
      if (wait >= 1) expect(fits(at + wait - 1)).toBe(false);
      expect(wait).toBeLessThanOrEqual(windowMs * (1 + 1 / limit) + 1);
    }
  });

  test("the refusal says the server's wait: about a minute up to 90 s (MSG-G, D1608), then whole minutes to the nearest; the counts come from the settings", () => {
    expect(agentRefusalText("YOUR_LIMIT", "minute", 30)).toBe(`You've just asked agents here ${MESSAGE_LIMITS.agentRunsPerPersonPerMinute === 2 ? "twice" : `${MESSAGE_LIMITS.agentRunsPerPersonPerMinute} times`}. Try again in about a minute.`);
    expect(agentRefusalText("YOUR_LIMIT", "minute", 61)).toContain("Try again in about a minute.");
    expect(agentRefusalText("YOUR_LIMIT", "minute", 90)).toContain("Try again in about a minute.");
    expect(agentRefusalText("YOUR_LIMIT", "minute", 91)).toContain("Try again in about 2 minutes.");
    expect(agentRefusalText("CONVERSATION_LIMIT", "minute", 72)).toBe("Agents have answered a lot here in the last minute. Try again in about a minute.");
    expect(agentRefusalText("YOUR_LIMIT", "hour", 1_500)).toBe(`You've asked agents here ${MESSAGE_LIMITS.agentRunsPerPersonPerHour} times in the last hour. Try again in about 25 minutes.`);
    expect(agentRefusalText("CONVERSATION_LIMIT", "hour", 4_000)).toBe("Agents have answered a lot here in the last hour. Try again in about an hour.");
    expect(agentRefusalText("CONVERSATION_LIMIT", "hour")).toBe("Agents have answered a lot here in the last hour. Try again later.");
    expect(agentRefusalText("BUSY", "minute", 30)).toBe(AGENT_REFUSAL_TEXT.BUSY);
  });

  test("a refused mention carries retryAfterS from the limiter: early or late in a minute (90 s or 45 s), the same words (MSG-G: the flicker)", async () => {
    const room = await newChannel(asha);
    const ask = async () => {
      resetMessagePostLimit();
      const asked = await say(asha, room.id, `${helperMention()} cap`);
      if (asked.body.agent.started) await waitSettled(asked.body.agent.messageId);
      return asked.body.agent;
    };
    let clock = Date.UTC(2032, 0, 1, 10, 0, 0);
    agentCapClock.now = () => clock;
    expect((await ask()).started).toBe(true);
    expect((await ask()).started).toBe(true);
    const early = await ask();
    expect(early).toEqual({ refused: "YOUR_LIMIT", window: "minute", retryAfterS: 90 });
    expect(agentRefusalText(early.refused, early.window, early.retryAfterS)).toContain("Try again in about a minute.");
    clock += 45_000;
    const late = await ask();
    expect(late).toEqual({ refused: "YOUR_LIMIT", window: "minute", retryAfterS: 45 });
    expect(agentRefusalText(late.refused, late.window, late.retryAfterS)).toContain("Try again in about a minute.");
    // And it is true: just before the wait the next ask is refused, at it the run starts.
    clock += 44_000;
    expect((await ask()).refused).toBe("YOUR_LIMIT");
    clock += 1_000;
    expect((await ask()).started).toBe(true);
  }, 30_000);
});

describe("the Threads count in the bootstrap", () => {
  const allListed = async (session: Session) => {
    const threads: Json[] = [];
    let cursor: string | null = null;
    do {
      const page = await api(session, "GET", `/messages/threads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
      threads.push(...(page.body.threads as Json[]));
      cursor = page.body.nextCursor;
    } while (cursor);
    return threads;
  };

  test("threadsUnread is exactly the Threads list's threads with unread replies, beyond the first page; unreadable conversations are left out", async () => {
    const room = await newChannel(asha);
    expect((await api(asha, "POST", `/messages/channels/${room.id}/members`, { userIds: [bo.userId] })).status).toBe(200);
    const before = (await api(bo, "GET", "/messages/bootstrap")).body.threadsUnread as number;
    const roots: string[] = [];
    for (let index = 0; index < 23; index += 1) {
      resetMessagePostLimit();
      const root = await say(asha, room.id, `thread ${index}`);
      roots.push(root.body.message.id);
      expect((await api(bo, "PUT", `/messages/messages/${root.body.message.id}/follow`, {})).status).toBe(200);
      await say(asha, room.id, `reply ${index}`, { threadRootId: root.body.message.id });
    }
    // One read, one unfollowed: neither counts.
    const read = await api(bo, "GET", `/messages/messages/${roots[0]}/thread`);
    await api(bo, "POST", `/messages/messages/${roots[0]}/thread/read`, { seq: (read.body.replies as Json[]).at(-1)!.seq });
    await api(bo, "DELETE", `/messages/messages/${roots[1]}/follow`);
    // A private conversation Bo is removed from: its followed thread leaves the count with the list.
    const hidden = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${hidden.id}/members`, { userIds: [bo.userId] });
    resetMessagePostLimit();
    const secretRoot = await say(asha, hidden.id, "secret thread");
    await api(bo, "PUT", `/messages/messages/${secretRoot.body.message.id}/follow`, {});
    await say(asha, hidden.id, "secret reply", { threadRootId: secretRoot.body.message.id });
    expect((await api(bo, "GET", "/messages/bootstrap")).body.threadsUnread).toBe(before + 22);
    expect((await api(asha, "DELETE", `/messages/channels/${hidden.id}/members/${bo.userId}`)).status).toBe(200);
    const listed = await allListed(bo);
    const boot = (await api(bo, "GET", "/messages/bootstrap")).body.threadsUnread;
    expect(boot).toBe(listed.filter((thread) => thread.unread > 0).length);
    expect(boot).toBe(before + 21);
    expect(boot).toBeGreaterThan(20);
    // Asha's own replies are not unread for her.
    expect((await api(asha, "GET", "/messages/bootstrap")).body.threadsUnread).toBe((await allListed(asha)).filter((thread) => thread.unread > 0).length);
  }, 60_000);
});
