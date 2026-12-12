import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, uniqueName } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";
import { settleAgentRunsAfterEach } from "./support/agentRuns";
import { startObedientModel } from "./support/obedientModel";

const { MESSAGE_LIMITS, agentMentionMarkdown } = await import("../shared/messages");
const { deleteProvider } = await import("../server/agents/providers");

/**
 * MSG-K (D1623, MSG-E review E): an agent answering in a conversation with its knowledge tool on is bounded
 * to `MESSAGE_LIMITS.agentRunSteps` model calls. A model that asks for the tool on EVERY call (the
 * local fake in tests/support/obedientModel.ts; never a real model) gets the tool on all but the last call,
 * which goes out without tools; the run ends `step_limit` with the plain note, is not a failure, and its
 * tokens are recorded and charged exactly once.
 */

retireUsersAfterFile();
settleAgentRunsAfterEach();
const model = startObedientModel();
let admin: Session;
let asha: Session;
let scholarId = "";
let providerId = "";
let channelId = "";

type Turn = { role: string; content: string };
/** The fake model's own prompt-token count for one call (tests/support/obedientModel.ts). */
const promptTokens = (messages: Turn[]) => Math.ceil(messages.map((turn) => typeof turn.content === "string" ? turn.content : "").join("\n").replace(/\\n/g, "\n").replace(/\\"/g, "\"").length / 4);

beforeAll(async () => {
  admin = await person("Kb Admin", "admin");
  asha = await person("Kb Asha");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Obedient"), baseUrl: model.baseUrl, apiKey: "sk-test-obedient-000000000002", defaultModel: "obedient-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const kb = await api(asha, "POST", "/knowledge", { name: uniqueName("FAQ"), keywordOnly: true });
  expect(kb.status).toBe(201);
  const scholar = await api(asha, "POST", "/agents", { name: uniqueName("Scholar"), providerId, tools: [{ source: "knowledge", kbId: kb.body.knowledgeBase.id }], maxSteps: 10 });
  expect(scholar.status).toBe(201);
  scholarId = scholar.body.agent.id;
  const on = await api(asha, "PATCH", `/agents/${scholarId}`, { messagesKnowledge: true, expectedRevision: scholar.body.agent.revision });
  expect(on.status).toBe(200);
  const settings = await api(admin, "GET", "/workspace/settings");
  expect((await api(admin, "PUT", "/workspace/settings", { settings: { messagesAgents: true }, revision: settings.body.revision })).status).toBe(200);
  channelId = (await newChannel(asha)).id;
});
afterAll(() => {
  // Directly (the file's accounts may already be retired): the switch off and the provider gone, as other files expect.
  db.query("DELETE FROM team_settings WHERE key = 'messages_agents'").run();
  deleteProvider(admin.userId, providerId);
  model.stop();
});

describe("a knowledge run at its step bound", () => {
  test("a model asking for the tool every time stops at the bound: step_limit, the note, tokens recorded and charged once", async () => {
    const marker = uniqueName("kbbound");
    const usageBefore = db.query("SELECT COALESCE(SUM(runs), 0) AS runs, COALESCE(SUM(prompt_tokens), 0) AS prompt, COALESCE(SUM(completion_tokens), 0) AS completion FROM agent_usage_daily WHERE user_id = ? AND agent_id = ?").get(asha.userId, scholarId) as { runs: number; prompt: number; completion: number };
    const asked = await api(asha, "POST", `/messages/channels/${channelId}/messages`, { markdown: `${agentMentionMarkdown("Scholar", scholarId)} ${marker} INJECT searchever:plan` });
    expect(asked.status).toBe(201);
    expect(asked.body.agent.started).toBe(true);
    const replyId = asked.body.agent.messageId as string;
    const until = Date.now() + 15_000;
    let reply: { agent_state: string | null; agent_error: string | null; body_md: string } | null = null;
    while (Date.now() < until) {
      reply = db.query("SELECT agent_state, agent_error, body_md FROM messages WHERE id = ?").get(replyId) as typeof reply;
      if (reply?.agent_state !== "running") break;
      await Bun.sleep(20);
    }
    const calls = model.calls.filter((call) => JSON.stringify(call.body).includes(marker));
    // The bound: exactly agentRunSteps calls (the agent's own 10 steps are capped), tools on all but the last.
    expect(calls.length).toBe(MESSAGE_LIMITS.agentRunSteps);
    expect(calls.map((call) => call.body.tools?.map((tool) => tool.function.name) ?? [])).toEqual([
      ...Array.from({ length: MESSAGE_LIMITS.agentRunSteps - 1 }, () => ["knowledge__search_knowledge"]),
      []
    ]);
    // Not a failure: the reply is done, with the plain step-limit note.
    expect(reply!.agent_state).not.toBe("failed");
    expect(reply!.agent_state).not.toBe("running");
    expect(reply!.agent_error).toBeNull();
    expect(reply!.body_md).toContain("reached its step limit");
    const run = db.query("SELECT status, error_code, steps, tool_calls, prompt_tokens, completion_tokens FROM agent_runs WHERE agent_id = ? ORDER BY rowid DESC LIMIT 1").get(scholarId) as { status: string; error_code: string | null; steps: number; tool_calls: number; prompt_tokens: number; completion_tokens: number };
    expect(run).toMatchObject({ status: "step_limit", error_code: null, steps: MESSAGE_LIMITS.agentRunSteps, tool_calls: MESSAGE_LIMITS.agentRunSteps - 1 });
    // Every call's prompt is counted once (the fake reports ceil(chars / 4) per call).
    expect(run.prompt_tokens).toBe(calls.reduce((sum, call) => sum + promptTokens(call.body.messages as Turn[]), 0));
    expect(run.completion_tokens).toBeGreaterThan(0);
    // Charged once: the day's ledger grew by this run's tokens and by one run.
    const usageAfter = db.query("SELECT COALESCE(SUM(runs), 0) AS runs, COALESCE(SUM(prompt_tokens), 0) AS prompt, COALESCE(SUM(completion_tokens), 0) AS completion FROM agent_usage_daily WHERE user_id = ? AND agent_id = ?").get(asha.userId, scholarId) as typeof usageBefore;
    expect({ runs: usageAfter.runs - usageBefore.runs, prompt: usageAfter.prompt - usageBefore.prompt, completion: usageAfter.completion - usageBefore.completion })
      .toEqual({ runs: 1, prompt: run.prompt_tokens, completion: run.completion_tokens });
    const finish = db.query("SELECT metadata_json FROM audit_log WHERE event_type = 'agents.run.finish' AND metadata_json LIKE ? ORDER BY rowid DESC LIMIT 1").get(`%${scholarId}%`) as { metadata_json: string };
    expect(JSON.parse(finish.metadata_json)).toMatchObject({ via: "messages", status: "step_limit", steps: MESSAGE_LIMITS.agentRunSteps, toolCalls: MESSAGE_LIMITS.agentRunSteps - 1 });
  });
});
