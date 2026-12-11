import { afterAll, beforeAll, expect, test } from "bun:test";
import { createUser, type Session } from "./support/harness";
import { pool } from "./support/searchKinds";
import { seedForm } from "./support/searchRows";

/**
 * MCP `search_forms` with a key limited to chosen forms: the key's reach is part of the query, so
 * LIMIT counts only the forms the key may see (before, the tool filtered after LIMIT and a key
 * allowed 2 of 30 matching forms could get none). Inline and executor answers stay equal.
 */
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");

const before = pool.searchPoolSettingsForTests();
afterAll(() => pool.configureSearchPoolForTests(before));

let me: Session;
beforeAll(async () => { me = await createUser("Forms key scope"); });

test("a key allowed 2 of 30 matching forms gets both with limit 5, inline and in an executor", async () => {
  const term = `fk${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
  // The two the key may see have the longest texts, so they rank below the other 28.
  const forms = Array.from({ length: 30 }, (_, at) => seedForm(me.userId, `Form ${at}`, `${term} ${"more words ".repeat(at >= 28 ? 40 : at % 4)}`));
  const allowed = [forms[28]!.id, forms[29]!.id];
  const key = createApiKey(me.userId, { name: "Two forms", surfaces: "both", grants: allowed.map((resourceId) => ({ module: "forms", permission: "read", resourceKind: "form", resourceId })), expiresInDays: 30 } as Parameters<typeof createApiKey>[1]);
  const ask = async () => {
    resetMcpLimits();
    const result = await invokeMcpToolForTests("search_forms", { q: term, limit: 5 }, key.id);
    return JSON.parse(result.content[0]!.text) as { items: Array<{ id: string }> };
  };
  pool.configureSearchPoolForTests({ workers: 0 });
  const inline = await ask();
  expect(inline.items.map((item) => item.id).sort()).toEqual([...allowed].sort());
  pool.configureSearchPoolForTests({ workers: 1, deadlineMs: 10_000 });
  await pool.searchPoolReadyForTests();
  expect(JSON.stringify(await ask())).toBe(JSON.stringify(inline));
  // A key over every form still gets the first five.
  const wide = createApiKey(me.userId, { name: "All forms", surfaces: "both", grants: [{ module: "forms", permission: "read", resourceKind: null, resourceId: null }], expiresInDays: 30 } as Parameters<typeof createApiKey>[1]);
  resetMcpLimits();
  const all = JSON.parse((await invokeMcpToolForTests("search_forms", { q: term, limit: 5 }, wide.id)).content[0]!.text) as { items: unknown[] };
  expect(all.items).toHaveLength(5);
}, 30_000);
