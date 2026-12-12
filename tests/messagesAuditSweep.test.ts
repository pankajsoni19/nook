import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, person, uniqueName } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { sweepAgentAudit } = await import("../server/agents/audit");
const { readAgentSettings } = await import("../server/agents/settings");
const { deleteProvider } = await import("../server/agents/providers");

/**
 * MSG-K (D1623, MSG-F review): the agent audit retention sweep and the runs agents make in Messages
 * (`via = 'chat'`, no chat, label `messages`). The documented rule (docs/OPERATIONS.md, Messages agents):
 * their rows are pruned with the agent audit retention, like API and MCP runs. So: one older than the
 * retention goes; one inside it stays; one still going stays however old; a `via = 'chat'` row that is
 * not Messages' (no `messages` label) is never touched by this sweep.
 */

retireUsersAfterFile();
let admin: Session;
let asha: Session;
let agentId = "";
let providerId = "";

const DAY = 86_400_000;
const insert = (id: string, queuedAt: string, status: string, label: string | null) =>
  db.query(`INSERT INTO agent_runs (id, via, agent_id, agent_revision, prompt_sha256, preamble_version, chat_id, user_id, key_id, provider_id, model, status, label, queued_at, finished_at)
    VALUES (?, 'chat', ?, 1, ?, 1, NULL, ?, NULL, ?, 'm-1', ?, ?, ?, ?)`).run(id, agentId, "0".repeat(64), asha.userId, providerId, status, label, queuedAt, status === "running" ? null : queuedAt);
const exists = (id: string) => db.query("SELECT 1 FROM agent_runs WHERE id = ?").get(id) !== null;

beforeAll(async () => {
  admin = await person("Swp Admin", "admin");
  asha = await person("Swp Asha");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Sweep"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-audit-sweep-000000001", defaultModel: "m-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const helper = await api(asha, "POST", "/agents", { name: uniqueName("Sweep Helper"), providerId });
  expect(helper.status).toBe(201);
  agentId = helper.body.agent.id;
});
afterAll(() => {
  // Directly (the file's accounts may already be retired): the provider gone, as other files expect.
  deleteProvider(admin.userId, providerId);
});

describe("the audit retention sweep and Messages' conversation runs", () => {
  test("past the retention: gone; inside it, still going, or not Messages': kept", () => {
    const days = readAgentSettings().auditRetentionDays;
    expect(days).toBeGreaterThanOrEqual(7);
    const at = (ageDays: number) => new Date(Date.now() - ageDays * DAY).toISOString();
    const expired = crypto.randomUUID();
    const inside = crypto.randomUUID();
    const going = crypto.randomUUID();
    const notMessages = crypto.randomUUID();
    insert(expired, at(days + 1), "ok", "messages");
    insert(inside, at(days - 1), "step_limit", "messages");
    insert(going, at(days + 30), "running", "messages");
    insert(notMessages, at(days + 30), "ok", null);
    try {
      expect(sweepAgentAudit()).toBeGreaterThanOrEqual(1);
      expect({ expired: exists(expired), inside: exists(inside), going: exists(going), notMessages: exists(notMessages) })
        .toEqual({ expired: false, inside: true, going: true, notMessages: true });
      // A second sweep finds nothing more of these.
      sweepAgentAudit();
      expect([exists(inside), exists(going), exists(notMessages)]).toEqual([true, true, true]);
    } finally {
      db.query("DELETE FROM agent_runs WHERE id IN (?, ?, ?, ?)").run(expired, inside, going, notMessages);
    }
  });
});
