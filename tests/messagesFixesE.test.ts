import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, post, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";
import { settleAgentRunsAfterEach } from "./support/agentRuns";
import { startObedientModel } from "./support/obedientModel";

const { agentCapClock, finishReply } = await import("../server/messages/agentRuns");
const { messageRow } = await import("../server/messages/service");
const { resetMessagePostLimit } = await import("../server/messages/routes");
const { deleteProvider } = await import("../server/agents/providers");
const { resetAgentRateLimitsForTests } = await import("../server/agents/limits");
const { agentErrorText, agentMentionMarkdown } = await import("../shared/messages");

/**
 * MSG-E fixes (server): the delete race (A1, T800), a cancel leaves no row (B5), pins and forwards of
 * unfinished answers (B1), the agents among a thread's repliers and the "is thinking" flag (B4), and
 * the failure codes (B7). The model OBEYS what it reads (tests/support/obedientModel.ts): `INJECT hold`
 * waits 2.5 s before its first character, `INJECT slow` streams 40 chunks 150 ms apart.
 */

retireUsersAfterFile();
settleAgentRunsAfterEach();
const model = startObedientModel();
let admin: Session;
let asha: Session;
let bo: Session;
let cy: Session;
let outsider: Session;
let providerId: string;
let helperId: string;
let privateId: string;
let room: Json;

const helperMention = () => agentMentionMarkdown("Helper", helperId);
const stateOf = (id: string) => db.query("SELECT agent_state, agent_error, body_md FROM messages WHERE id = ?").get(id) as { agent_state: string | null; agent_error: string | null; body_md: string } | null;
const waitDone = async (id: string, ms = 15_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (stateOf(id)?.agent_state !== "running") return stateOf(id);
    await Bun.sleep(20);
  }
  throw new Error("the agent's reply stayed running");
};
const runEnded = async (runId: string, ms = 15_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const row = db.query("SELECT status, finished_at FROM agent_runs WHERE id = ?").get(runId) as { status: string; finished_at: string | null } | null;
    if (row?.finished_at) return row;
    await Bun.sleep(20);
  }
  throw new Error("the run did not end");
};
const mentionAgent = (session: Session, channelId: string, text: string, extra: Json = {}) => {
  resetMessagePostLimit();
  return api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown: text, ...extra });
};
const bells = (userId: string) => (db.query("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND module = 'messages'").get(userId) as { n: number }).n;
const counters = (id: string) => db.query("SELECT reply_count, last_reply_at, reply_user_ids FROM messages WHERE id = ?").get(id) as { reply_count: number; last_reply_at: string | null; reply_user_ids: string | null } | null;

beforeAll(async () => {
  admin = await person("Fxe Admin", "admin");
  asha = await person("Fxe Asha");
  bo = await person("Fxe Bo");
  cy = await person("Fxe Cy");
  outsider = await person("Fxe Out");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Obedient"), baseUrl: model.baseUrl, apiKey: "sk-test-obedient-000000000003", defaultModel: "obedient-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const helper = await api(asha, "POST", "/agents", { name: "Helper", systemPrompt: "FIXES-E-SYSTEM", providerId });
  helperId = helper.body.agent.id;
  // Shared with everyone in the workspace except nobody: view for all users.
  db.query("UPDATE agents SET visibility = 'all_users', all_users_level = 'view' WHERE id = ?").run(helperId);
  privateId = (await api(bo, "POST", "/agents", { name: "Bo's own", providerId })).body.agent.id;
  room = await newChannel(asha);
  expect((await api(asha, "POST", `/messages/channels/${room.id}/members`, { userIds: [bo.userId, cy.userId] })).status).toBe(200);
  const current = await api(admin, "GET", "/workspace/settings");
  expect((await api(admin, "PUT", "/workspace/settings", { settings: { messagesAgents: true }, revision: current.body.revision })).status).toBe(200);
});
beforeEach(() => {
  resetMessagePostLimit();
  resetAgentRateLimitsForTests();
  agentCapClock.now = () => Date.now();
});
afterAll(() => {
  db.query("DELETE FROM team_settings WHERE key = 'messages_agents'").run();
  db.query("UPDATE agents SET visibility = 'private', deleted_at = ? WHERE owner_id IN (?, ?)").run(new Date().toISOString(), asha.userId, bo.userId);
  deleteProvider(admin.userId, providerId);
  model.stop();
});

describe("A1 (T800): deleting the question stops the answer, whenever it happens", () => {
  /** Asks, waits `delayMs` (the model holding or streaming), deletes the question, and proves nothing was written. */
  async function deleteDuring(verb: "hold" | "slow", delayMs: number, inThread: boolean) {
    const root = inThread ? await post(cy, room.id, `a thread ${uniqueName("t")}`) : null;
    if (root) await post(cy, room.id, "an earlier reply", { threadRootId: root.message.id });
    const before = root ? counters(root.message.id) : null;
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT ${verb} ${uniqueName("q")}`, root ? { threadRootId: root.message.id } : {});
    expect(asked.body.agent.started).toBe(true);
    // Bo's own question notifies the thread's followers as any reply does; nothing after that may.
    const bellsBefore = [bells(bo.userId), bells(cy.userId)];
    const replyId = asked.body.agent.messageId as string;
    const runId = messageRow(replyId)!.agent_run_id!;
    if (delayMs) await Bun.sleep(delayMs);
    expect((await api(bo, "DELETE", `/messages/messages/${asked.body.message.id}`)).status).toBe(200);
    // Atomic with the delete: the "Thinking…" row is gone at once.
    expect(messageRow(replyId)).toBeNull();
    expect((await runEnded(runId)).status).toBe("cancelled");
    await Bun.sleep(50);
    expect(messageRow(replyId)).toBeNull();
    expect([bells(bo.userId), bells(cy.userId)]).toEqual(bellsBefore);
    // The thread as before the question, but with the question gone too.
    if (root) expect(counters(root.message.id)).toEqual(before);
    else expect(messageRow(asked.body.message.id)).toBeNull();
  }

  test("before the first token: in the timeline and in a thread", async () => {
    await deleteDuring("hold", 0, false);
    await deleteDuring("hold", 300, true);
  }, 30_000);

  test("mid-stream: in the timeline and in a thread", async () => {
    await deleteDuring("slow", 900, false);
    await deleteDuring("slow", 1_200, true);
  }, 30_000);

  test("after the last chunk but before the write: finishReply re-checks inside its transaction and writes nothing", async () => {
    for (const inThread of [false, true]) {
      const root = inThread ? await post(cy, room.id, `a thread ${uniqueName("t")}`) : null;
      const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold ${uniqueName("q")}`, root ? { threadRootId: root.message.id } : {});
      const replyId = asked.body.agent.messageId as string;
      const rootId = root ? root.message.id : asked.body.message.id;
      expect(counters(rootId)!.reply_count).toBe(root ? 2 : 1);
      // The question goes between the model's last chunk and the write (the row is marked deleted, as a
      // tombstone would be, without the delete path's own clean-up): the write must notice.
      db.query("UPDATE messages SET body_md = '', text_fallback = '', blocks_json = NULL, deleted_at = ? WHERE id = ?").run(new Date().toISOString(), asked.body.message.id);
      const bellsBefore = bells(bo.userId);
      expect(finishReply(replyId, { status: "ok", text: "The answer.", errorCode: null, truncated: false, firstOutput: true })).toBe("removed");
      expect(messageRow(replyId)).toBeNull();
      expect(bells(bo.userId)).toBe(bellsBefore);
      // The placeholder goes and the thread is recounted (the question, a reply, is still counted until its own delete path runs).
      // A deleted top-level question left with no reply goes too (no empty tombstone).
      if (root) expect(counters(rootId)!.reply_count).toBe(1);
      else expect(messageRow(rootId)).toBeNull();
      // The run's own end later finds nothing to write.
      expect(finishReply(replyId, { status: "ok", text: "Again.", errorCode: null, truncated: false })).toBe("skipped");
    }
  }, 30_000);

  test("the run no longer allowed where it was asked at write time: failed NO_LONGER_ALLOWED, no text, nobody notified", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold ${uniqueName("q")}`);
    const replyId = asked.body.agent.messageId as string;
    const bellsBefore = bells(bo.userId);
    // Bo leaves the conversation's members (no longer posts there).
    db.query("DELETE FROM channel_members WHERE channel_id = ? AND user_id = ?").run(room.id, bo.userId);
    try {
      expect(finishReply(replyId, { status: "ok", text: "SECRET ANSWER", errorCode: null, truncated: false })).toBe("failed");
      expect(stateOf(replyId)).toEqual({ agent_state: "failed", agent_error: "NO_LONGER_ALLOWED", body_md: "" });
      expect(bells(bo.userId)).toBe(bellsBefore);
    } finally {
      db.query("INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(room.id, bo.userId, new Date().toISOString());
    }
  });

  test("the switch turned off at write time: failed NO_LONGER_ALLOWED, no text, nobody notified (closing check)", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold ${uniqueName("q")}`);
    const replyId = asked.body.agent.messageId as string;
    const bellsBefore = [bells(bo.userId), bells(cy.userId)];
    const setSwitch = async (on: boolean) => {
      const current = await api(admin, "GET", "/workspace/settings");
      expect((await api(admin, "PUT", "/workspace/settings", { settings: { messagesAgents: on }, revision: current.body.revision })).status).toBe(200);
    };
    // The stored switch flips between the model's last chunk and the write (no settings hook runs).
    db.query("UPDATE team_settings SET value_json = 'false' WHERE key = 'messages_agents'").run();
    try {
      expect(finishReply(replyId, { status: "ok", text: "SECRET ANSWER", errorCode: null, truncated: false })).toBe("failed");
      expect(stateOf(replyId)).toEqual({ agent_state: "failed", agent_error: "NO_LONGER_ALLOWED", body_md: "" });
      expect([bells(bo.userId), bells(cy.userId)]).toEqual(bellsBefore);
    } finally {
      await setSwitch(true);
    }
  });

  test("the agent's share withdrawn at write time: failed REFUSED, no text, nobody notified (closing check)", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold ${uniqueName("q")}`);
    const replyId = asked.body.agent.messageId as string;
    const bellsBefore = [bells(bo.userId), bells(cy.userId)];
    db.query("UPDATE agents SET visibility = 'private' WHERE id = ?").run(helperId);
    try {
      expect(finishReply(replyId, { status: "ok", text: "SECRET ANSWER", errorCode: null, truncated: false })).toBe("failed");
      expect(stateOf(replyId)).toEqual({ agent_state: "failed", agent_error: "REFUSED", body_md: "" });
      expect([bells(bo.userId), bells(cy.userId)]).toEqual(bellsBefore);
    } finally {
      db.query("UPDATE agents SET visibility = 'all_users', all_users_level = 'view' WHERE id = ?").run(helperId);
    }
  });

  test("deleting the question also removes reactions and pins on its Thinking row (closing check)", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold ${uniqueName("q")}`);
    const replyId = asked.body.agent.messageId as string;
    db.query("INSERT OR IGNORE INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, '👍', ?)").run(replyId, cy.userId, new Date().toISOString());
    expect((await api(bo, "DELETE", `/messages/messages/${asked.body.message.id}`)).status).toBe(200);
    expect(messageRow(replyId)).toBeNull();
    expect((db.query("SELECT COUNT(*) AS n FROM reactions WHERE target_kind = 'message' AND target_id = ?").get(replyId) as { n: number }).n).toBe(0);
  });
});

describe("B5: a cancelled run leaves no row", () => {
  test("cancel in a thread: the row goes for everyone, the counters are as before, a stream reader hears message.deleted", async () => {
    const root = await post(cy, room.id, `thread ${uniqueName("t")}`);
    await post(asha, room.id, "a person's reply", { threadRootId: root.message.id });
    const before = counters(root.message.id);
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold`, { threadRootId: root.message.id });
    const replyId = asked.body.agent.messageId as string;
    expect(counters(root.message.id)!.reply_count).toBe(before!.reply_count + 2);
    const cancelled = await api(bo, "POST", `/messages/messages/${replyId}/agent/cancel`, {});
    expect(cancelled).toMatchObject({ status: 200, body: { cancelled: true, messageId: replyId, threadRootId: root.message.id } });
    expect(messageRow(replyId)).toBeNull();
    // Bo's own mention stays (a reply by Bo): one more than before, never the placeholder.
    expect(counters(root.message.id)!.reply_count).toBe(before!.reply_count + 1);
    const thread = (await api(cy, "GET", `/messages/messages/${root.message.id}/thread`)).body;
    expect((thread.replies as Json[]).some((message) => message.id === replyId)).toBe(false);
    const events = db.query("SELECT type FROM message_events WHERE message_id = ? ORDER BY id").all(replyId) as Array<{ type: string }>;
    expect(events.map((event) => event.type)).toEqual(["message.created", "message.deleted"]);
  });
});

describe("B1: unfinished answers cannot be pinned or forwarded", () => {
  test("running and failed rows are refused with PIN_NOT_ALLOWED / FORWARD_NOT_ALLOWED; a done answer pins", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold`);
    const replyId = asked.body.agent.messageId as string;
    expect(await api(asha, "PUT", `/messages/messages/${replyId}/pin`, {})).toMatchObject({ status: 400, body: { code: "PIN_NOT_ALLOWED" } });
    expect(await api(asha, "POST", `/messages/messages/${replyId}/forward`, { targets: [room.id] })).toMatchObject({ status: 400, body: { code: "FORWARD_NOT_ALLOWED" } });
    await api(bo, "POST", `/messages/messages/${replyId}/agent/cancel`, {});
    const failed = await mentionAgent(bo, room.id, `${helperMention()} INJECT fail`);
    await waitDone(failed.body.agent.messageId);
    expect(await api(asha, "PUT", `/messages/messages/${failed.body.agent.messageId}/pin`, {})).toMatchObject({ status: 400, body: { code: "PIN_NOT_ALLOWED" } });
    resetAgentRateLimitsForTests();
    const ok = await mentionAgent(bo, room.id, `${helperMention()} quick`);
    await waitDone(ok.body.agent.messageId);
    expect((await api(asha, "PUT", `/messages/messages/${ok.body.agent.messageId}/pin`, {})).status).toBe(200);
  }, 20_000);
});

describe("B4: the agents among a thread's repliers, and who is thinking", () => {
  test("replyUsers carries the agent from the moment it thinks (its slot reserved); agentRunning names it until it answers", async () => {
    // Bo writes the root AND asks: after a reload the summary still shows the agent's tile.
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold`);
    const rootId = asked.body.message.id as string;
    const running = (await api(cy, "GET", `/messages/messages/${rootId}`)).body.message;
    expect(running.agentRunning).toEqual({ name: "Helper" });
    expect(running.replyUsers).toEqual([{ id: helperId, name: "Helper", kind: "agent", avatarUrl: null, icon: null, color: null }]);
    await waitDone(asked.body.agent.messageId);
    const done = (await api(cy, "GET", `/messages/messages/${rootId}`)).body.message;
    expect(done.agentRunning).toBeNull();
    expect(done.replyUsers.map((user: Json) => `${user.kind}:${user.name}`)).toEqual(["agent:Helper"]);
    // Replies are not roots: no flag there.
    expect((await api(cy, "GET", `/messages/messages/${asked.body.agent.messageId}`)).body.message.agentRunning).toBeUndefined();
  }, 20_000);
});

describe("B7: failure codes say what happened", () => {
  test("an HTTP error from the model is MODEL_ERROR; the owner is named only to readers who may open the agent", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT fail`);
    expect(await waitDone(asked.body.agent.messageId)).toMatchObject({ agent_state: "failed", agent_error: "MODEL_ERROR" });
    const asCy = (await api(cy, "GET", `/messages/messages/${asked.body.agent.messageId}`)).body.message.agent;
    expect(asCy).toEqual({ state: "failed", error: "MODEL_ERROR", owner: expect.stringContaining("Fxe Asha"), canCancel: false, activitySeq: expect.any(Number) });
    expect(agentErrorText("MODEL_ERROR", null, "Asha")).toBe("the AI model returned an error. Ask again; if it keeps failing, tell the agent's owner (Asha).");
    // Bo's private agent: Cy cannot open it, so its owner is not named to her.
    const own = await mentionAgent(bo, room.id, `${agentMentionMarkdown("Bo's own", privateId)} INJECT fail`);
    await waitDone(own.body.agent.messageId);
    expect((await api(cy, "GET", `/messages/messages/${own.body.agent.messageId}`)).body.message.agent.owner).toBeNull();
    expect((await api(bo, "GET", `/messages/messages/${own.body.agent.messageId}`)).body.message.agent.owner).toEqual(expect.stringContaining("Fxe Bo"));
    expect(agentErrorText("MODEL_ERROR", null, null)).toBe("the AI model returned an error. Ask again; if it keeps failing, tell the agent's owner.");
  }, 20_000);

  test("an empty answer is a failed row (EMPTY_ANSWER), never a done one", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold`);
    const replyId = asked.body.agent.messageId as string;
    const bellsBefore = bells(bo.userId);
    expect(finishReply(replyId, { status: "ok", text: "   ", errorCode: null, truncated: false })).toBe("failed");
    expect(stateOf(replyId)).toEqual({ agent_state: "failed", agent_error: "EMPTY_ANSWER", body_md: "" });
    expect(bells(bo.userId)).toBe(bellsBefore);
    expect(agentErrorText("EMPTY_ANSWER", null)).toBe("the AI model sent back an empty answer. Ask again, perhaps in other words.");
  });

  test("no answer reaching Nook stays MODEL_UNAVAILABLE", () => {
    expect(agentErrorText("MODEL_UNAVAILABLE", null)).toBe("the AI model did not respond. Ask again in a moment.");
  });

  test("an outsider learns nothing new from the cancel route once the row is gone", async () => {
    const asked = await mentionAgent(bo, room.id, `${helperMention()} INJECT hold`);
    const replyId = asked.body.agent.messageId as string;
    await api(bo, "POST", `/messages/messages/${replyId}/agent/cancel`, {});
    expect((await api(outsider, "POST", `/messages/messages/${replyId}/agent/cancel`, {})).status).toBe(404);
    expect((await api(outsider, "POST", `/messages/messages/${crypto.randomUUID()}/agent/cancel`, {})).status).toBe(404);
  });
});
