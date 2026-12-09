import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { db, type Session } from "./support/harness";
import { api, person, uniqueName } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { deleteProvider } = await import("../server/agents/providers");
const { listAuditRuns, exportAuditRuns, auditFacets, auditVisibleTo, auditRunDetail } = await import("../server/agents/audit");
const { registeredMigrations } = await import("../server/migrations");

/**
 * Review F, H1 (D1603): the Audit log's readers list API, MCP and report runs and the Messages runs
 * (T808) without walking Chat's turns. Each reader takes the two kinds in separate branches, each with
 * its own partial index (040's `via <> 'chat'`, 180's Messages runs); the answers are the ones of the
 * single `via <> 'chat' OR (Messages run)` filter, row for row, in order and across pages.
 */

retireUsersAfterFile();
let admin: Session;
let asha: Session;
let bo: Session;
let providerId: string;
let helperId: string;
let keyId: string;
const runIds: string[] = [];

const OR_FILTER = "(r.via <> 'chat' OR (r.chat_id IS NULL AND r.label = 'messages'))";

beforeAll(async () => {
  admin = await person("Aix Admin", "admin");
  asha = await person("Aix Asha");
  bo = await person("Aix Bo");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("AuditIx"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-audit-index-0000000001", defaultModel: "m-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const helper = await api(asha, "POST", "/agents", { name: "Index Helper", systemPrompt: "AUDIT-INDEX-SYSTEM", providerId });
  expect(helper.status).toBe(201);
  helperId = helper.body.agent.id;
  keyId = crypto.randomUUID();
  const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, "x");
  db.query("INSERT INTO mcp_api_keys (id, user_id, name, key_prefix, token_hash, scopes, created_at) VALUES (?, ?, 'Index key', ?, ?, '[]', ?)")
    .run(keyId, asha.userId, `mynotes_${suffix}`, `hash-${keyId}`, new Date().toISOString());
  const insert = db.query(`INSERT INTO agent_runs (id, via, agent_id, agent_revision, prompt_sha256, preamble_version, chat_id, user_id, key_id, provider_id, model, status, prompt_tokens, completion_tokens, label, queued_at, finished_at)
    VALUES (?, ?, ?, 1, ?, 1, NULL, ?, ?, ?, 'm-1', 'ok', 1, 1, ?, ?, ?)`);
  const base = Date.parse("2001-03-01T00:00:00.000Z");
  const run = (via: string, user: string, key: string | null, label: string | null, second: number) => {
    const id = crypto.randomUUID();
    const at = new Date(base + second * 1000).toISOString();
    insert.run(id, via, helperId, "0".repeat(64), user, key, providerId, label, at, at);
    runIds.push(id);
  };
  db.transaction(() => {
    // Chat-shaped runs (never audited), API runs, Messages runs; some share a second across kinds (the id breaks the tie).
    for (let n = 0; n < 60; n += 1) run("chat", n % 2 ? asha.userId : bo.userId, null, n % 3 ? null : "other", n);
    for (let n = 0; n < 40; n += 1) run("api", asha.userId, keyId, "nightly", n * 2);
    for (let n = 0; n < 30; n += 1) run("chat", n % 5 ? asha.userId : bo.userId, null, "messages", n * 3);
  })();
});
afterAll(() => {
  // API runs are append-only (040): they go the retention sweep's way, inside its guard row (they are years old).
  db.transaction(() => {
    db.query("INSERT INTO agent_retention_guard (id, cutoff) VALUES (1, ?)").run(new Date().toISOString());
    db.query("DELETE FROM agent_runs WHERE id IN (SELECT value FROM json_each(?))").run(JSON.stringify(runIds));
    db.query("DELETE FROM agent_retention_guard").run();
  })();
  db.query("DELETE FROM mcp_api_keys WHERE id = ?").run(keyId);
  db.query("UPDATE agents SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), helperId);
  deleteProvider(admin.userId, providerId);
});

const viewer = (session: Session, role = "member") => ({ userId: session.userId, role });
const oracle = (where: string, params: Record<string, string>) =>
  (db.query(`SELECT r.id FROM agent_runs r WHERE ${OR_FILTER} AND ${where} ORDER BY r.queued_at DESC, r.id DESC`).all(params) as Array<{ id: string }>).map((row) => row.id);
const allPages = (who: { userId: string; role: string }, filter: Record<string, string>) => {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let pages = 0; pages < 100; pages += 1) {
    const page = listAuditRuns(who, { ...filter, cursor });
    ids.push(...page.runs.map((run) => run.id));
    if (!page.nextCursor) return ids;
    cursor = page.nextCursor;
  }
  throw new Error("no end");
};

describe("H1 audit readers: the same answers as the single filter", () => {
  test("a member's list, paged to the end, and their export", () => {
    const expected = oracle("r.user_id = $user", { user: asha.userId });
    expect(expected.length).toBe(64);
    expect(allPages(viewer(asha), {})).toEqual(expected);
    expect(exportAuditRuns(viewer(asha), {}).runs.map((run) => run.id)).toEqual(expected);
    expect(allPages(viewer(bo), {})).toEqual(oracle("r.user_id = $user", { user: bo.userId }));
  });

  test("an admin's list (first page, by agent paged to the end, by owner, by key, by status and day)", () => {
    const who = viewer(admin, "admin");
    expect(listAuditRuns(who, {}).runs.map((run) => run.id)).toEqual(oracle("1", {}).slice(0, 50));
    // The fixture is years old, so it sits behind every other run: page the admin's list to its end.
    expect(allPages(who, {}).slice(-70)).toEqual(oracle("1", {}).slice(-70));
    expect(allPages(who, { agentId: helperId })).toEqual(oracle("r.agent_id = $agent", { agent: helperId }));
    expect(allPages(who, { ownerId: bo.userId })).toEqual(oracle("r.user_id = $user", { user: bo.userId }));
    expect(allPages(who, { keyId })).toEqual(oracle("r.key_id = $key", { key: keyId }));
    expect(allPages(who, { agentId: helperId, status: "ok", from: "2001-03-01", to: "2001-03-01" })).toEqual(oracle("r.agent_id = $agent", { agent: helperId }));
  });

  test("detail, facets and the nav gate", () => {
    const chatOnly = runIds[1]!;
    expect(() => auditRunDetail(viewer(asha), chatOnly)).toThrow();
    expect(auditRunDetail(viewer(asha), runIds[61]!).via).toBe("api");
    expect(auditRunDetail(viewer(asha), runIds[101]!).via).toBe("messages");
    expect(auditFacets(viewer(bo)).agents.map((agent) => agent.id)).toContain(helperId);
    expect(auditFacets(viewer(admin, "admin")).agents.map((agent) => agent.id)).toContain(helperId);
    expect(auditVisibleTo(viewer(bo))).toBe(true);
    expect(auditVisibleTo({ userId: crypto.randomUUID(), role: "member" })).toBe(false);
  });
});

describe("H1 plan guard: no reader walks agent_runs without an index", () => {
  test("every audit reader's statement reads agent_runs through an index, the Messages branch through 180's", () => {
    const seen: string[] = [];
    const original = db.query;
    (db as unknown as { query: typeof db.query }).query = ((sql: string) => {
      if (/agent_runs/.test(sql)) seen.push(sql);
      return original.call(db, sql);
    }) as typeof db.query;
    try {
      listAuditRuns(viewer(admin, "admin"), {});
      listAuditRuns(viewer(admin, "admin"), { agentId: helperId });
      listAuditRuns(viewer(asha), { cursor: "2001-03-01T00:00:30.000Z|z" });
      exportAuditRuns(viewer(asha), {});
      exportAuditRuns(viewer(asha), { runId: runIds[61]! });
      auditRunDetail(viewer(asha), runIds[61]!);
      auditFacets(viewer(admin, "admin"));
      auditVisibleTo(viewer(bo));
    } finally {
      delete (db as unknown as { query?: unknown }).query;
    }
    const readers = [...new Set(seen.filter((sql) => /^\s*(SELECT|WITH)/i.test(sql)))];
    expect(readers.length).toBeGreaterThanOrEqual(7);
    // A fresh schema without statistics: the plan SQLite picks from the indexes alone.
    const fresh = new Database(":memory:");
    for (const migration of registeredMigrations) fresh.transaction(() => migration.up(fresh))();
    const plans = readers.map((sql) => (fresh.query(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((row) => row.detail));
    fresh.close();
    for (const plan of plans) {
      for (const line of plan) if (/^(SCAN|SEARCH) r\b/.test(line)) expect(line).toMatch(/USING (COVERING )?INDEX|USING INTEGER PRIMARY KEY|USING PRIMARY KEY/);
    }
    const all = plans.flat().join(" | ");
    for (const index of ["agent_runs_messages_time", "agent_runs_messages_agent", "agent_runs_messages_user", "agent_runs_audit_time"]) expect(all).toContain(index);
  });
});
