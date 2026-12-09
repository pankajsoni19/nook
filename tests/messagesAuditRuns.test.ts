import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, person, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { deleteProvider } = await import("../server/agents/providers");

/**
 * T808 (docs/plan/MESSAGES.md §11.3): the runs agents make in Messages (`via = 'chat'`, no chat, label
 * `messages`) list in the agents' Audit log as via `messages`, metadata only for every reader (the
 * runner too): who ran it, which agent, when, tokens, outcome; never text, a label, an address, a
 * channel or a link. Chat's own runs stay out. Readers are the Audit log's: the runner and admins.
 */

retireUsersAfterFile();
let admin: Session;
let asha: Session;
let bo: Session;
let providerId: string;
let helperId: string;
let runId: string;

beforeAll(async () => {
  admin = await person("Mar Admin", "admin");
  asha = await person("Mar Asha");
  bo = await person("Mar Bo");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Audit"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-audit-runs-0000000001", defaultModel: "m-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const helper = await api(asha, "POST", "/agents", { name: "Audit Helper", systemPrompt: "AUDIT-RUNS-SYSTEM", providerId });
  expect(helper.status).toBe(201);
  helperId = helper.body.agent.id;
  runId = crypto.randomUUID();
  const at = new Date().toISOString();
  db.query(`INSERT INTO agent_runs (id, via, agent_id, agent_revision, prompt_sha256, preamble_version, chat_id, user_id, key_id, provider_id, model, status, error_code, prompt_tokens, completion_tokens, label, queued_at, finished_at)
    VALUES (?, 'chat', ?, 1, ?, 1, NULL, ?, NULL, ?, 'm-1', 'ok', NULL, 120, 30, 'messages', ?, ?)`).run(runId, helperId, "0".repeat(64), asha.userId, providerId, at, at);
});
afterAll(() => {
  db.query("DELETE FROM agent_runs WHERE id = ?").run(runId);
  db.query("UPDATE agents SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), helperId);
  deleteProvider(admin.userId, providerId);
});

const listed = async (session: Session) => {
  const page = await api(session, "GET", "/agents/audit");
  expect(page.status).toBe(200);
  return (page.body.runs as Json[]).find((run) => run.id === runId);
};

describe("T808 conversation runs in the Audit log", () => {
  test("the runner sees the run as 'messages', metadata only; the detail has no text, label, address or timeline", async () => {
    const run = (await listed(asha))!;
    expect(run).toMatchObject({ via: "messages", agentId: helperId, agentName: "Audit Helper", key: null, owner: { id: asha.userId }, status: "ok", promptTokens: 120, completionTokens: 30, label: null, full: false });
    const detail = await api(asha, "GET", `/agents/audit/${runId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.run).toMatchObject({ via: "messages", input: null, output: null, timeline: [], toolNames: [], clientAddress: null, label: null, full: false });
    expect(Object.keys(detail.body.run).some((key) => /channel|link|url/i.test(key))).toBe(false);
  });

  test("the Audit log's card names the source 'In Messages', with no key or API", async () => {
    const { auditCardMeta } = await import("../src/chat/AuditLog");
    const run = (await listed(asha))!;
    expect(auditCardMeta(run as never)).toStartWith("In Messages · 0 steps · 150 tokens");
  });

  test("an admin sees the metadata; another member neither lists nor opens it (404)", async () => {
    expect((await listed(admin))).toMatchObject({ via: "messages", full: false, owner: { id: asha.userId } });
    expect(await listed(bo)).toBeUndefined();
    expect((await api(bo, "GET", `/agents/audit/${runId}`)).status).toBe(404);
  });

  test("the facets name the agent; the runner's export holds the run without content; another's export never", async () => {
    const facets = await api(asha, "GET", "/agents/audit/facets");
    expect((facets.body.facets.agents as Json[]).some((agent) => agent.id === helperId)).toBe(true);
    const exported = await api(asha, "GET", `/agents/audit/export?runId=${runId}`);
    expect(exported.status).toBe(200);
    expect(exported.body.runs[0]).toMatchObject({ id: runId, via: "messages", input: null, output: null });
    expect((await api(admin, "GET", `/agents/audit/export?runId=${runId}`)).status).toBe(404);
  });
});
