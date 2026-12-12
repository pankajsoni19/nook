import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, request, type Session } from "./support/harness";
import { seedFile } from "./support/searchRows";

/**
 * T860, amendment 2026-12-10 to D1726: a member's crafted files (dense 256 KiB texts) and a phrase
 * query that ranks slowly. The search is stopped at the deadline (here 300 ms) with SEARCH_TOO_SLOW on
 * every surface that searches Files; the server's event loop keeps running meanwhile, another person's
 * ordinary search answers, and that person (only) then waits out a cooldown (SEARCH_BUSY, 429).
 */
const pool = await import("../server/searchPool");
const { createApiKey } = await import("../server/apiKeys");
const { invokeMcpToolForTests } = await import("../server/mcpTools");
const { resetMcpLimits } = await import("../server/mcpRateLimit");
const { resetSearchRateLimit } = await import("../server/searchRoutes");
const { searchDocuments } = await import("../server/documentSearch");

const DEADLINE_MS = 300;
const DENSE_FILES = Number(process.env.NOOK_TEST_DENSE_FILES ?? 24);
const HOSTILE_Q = '"a a a a" "a a a" "a a" "a a a a a"';
const before = pool.searchPoolSettingsForTests();
let hostile: Session;
let neighbour: Session;
let ordinaryFile = "";

beforeAll(async () => {
  hostile = await createUser("Crafted files");
  neighbour = await createUser("Ordinary searcher");
  const dense = "a ".repeat(128 * 1024);
  db.transaction(() => { for (let at = 0; at < DENSE_FILES; at += 1) seedFile(hostile.userId, `Dense ${at}`, dense); })();
  ordinaryFile = seedFile(neighbour.userId, "Quarterly plan", "the quarterly plan for the neighbour").id;
});
afterAll(() => pool.configureSearchPoolForTests(before));

const fresh = (deadlineMs = DEADLINE_MS) => {
  pool.configureSearchPoolForTests({ workers: 2, deadlineMs, limits: { cooldownMs: 60_000 } });
  resetSearchRateLimit();
  resetMcpLimits();
};

describe("a search that ranks too slowly", () => {
  test("is slow inline (the corpus is hostile enough for the deadline)", async () => {
    pool.configureSearchPoolForTests({ workers: 0 });
    const started = performance.now();
    await searchDocuments(hostile.userId, HOSTILE_Q, 20);
    const took = performance.now() - started;
    expect(took).toBeGreaterThan(DEADLINE_MS * 2);
  }, 60_000);

  test("REST: 503 SEARCH_TOO_SLOW within the deadline; the event loop never stalls; another person's search answers meanwhile; the executor is replaced", async () => {
    fresh();
    await pool.searchPoolReadyForTests();
    const pids = pool.searchPoolStateForTests().pids;
    let longest = 0;
    let last = performance.now();
    const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
    const started = performance.now();
    const slow = request(`/search?${new URLSearchParams({ q: HOSTILE_Q, scope: "files" })}`, {}, hostile);
    await Bun.sleep(30);
    const other = await request(`/search?${new URLSearchParams({ q: "quarterly", scope: "files" })}`, {}, neighbour);
    expect(other.status).toBe(200);
    expect(((await other.json()) as { results: Array<{ id: string }> }).results.map((hit) => hit.id)).toEqual([ordinaryFile]);
    const response = await slow;
    const took = performance.now() - started;
    clearInterval(ticker);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBeNull();
    expect(await response.json()).toEqual({ error: "This search took too long and was stopped. Try more specific words.", code: "SEARCH_TOO_SLOW" });
    expect(took).toBeLessThan(DEADLINE_MS + 250);
    expect(longest).toBeLessThan(50);
    await pool.searchPoolReadyForTests();
    expect(pool.searchPoolStateForTests().pids.filter((pid) => pids.includes(pid))).toHaveLength(1);
    // That person waits (429 SEARCH_BUSY, Retry-After the cooldown left: 60 s); the neighbour does not.
    const refused = await request(`/search?${new URLSearchParams({ q: "quarterly", scope: "files" })}`, {}, hostile);
    expect(refused.status).toBe(429);
    const left = Number(refused.headers.get("Retry-After"));
    expect(left).toBeGreaterThanOrEqual(59);
    // Their own pause, said as theirs and with its length (not "too many searches are running").
    expect(await refused.json()).toEqual({ error: `Your last search took too long, so search is paused for you for about ${left} seconds. Try more specific words.`, code: "SEARCH_BUSY", reason: "cooldown" });
    expect((await request(`/search?${new URLSearchParams({ q: "quarterly", scope: "files" })}`, {}, neighbour)).status).toBe(200);
  }, 30_000);

  test("⌘K (scope=all): 200; the Files section carries the error and its code, the other sections still answer", async () => {
    fresh();
    const response = await request(`/search?${new URLSearchParams({ q: HOSTILE_Q, scope: "all" })}`, {}, hostile);
    expect(response.status).toBe(200);
    const { sections } = (await response.json()) as { sections: Array<{ scope: string; error?: string; code?: string; results: unknown[] }> };
    const files = sections.find((section) => section.scope === "files")!;
    expect(files).toMatchObject({ results: [], error: "This search took too long and was stopped. Try more specific words.", code: "SEARCH_TOO_SLOW" });
    const notes = sections.find((section) => section.scope === "notes")!;
    expect(notes.error).toBeUndefined();
    // After the stop, that person's later sections are refused while the cooldown lasts, and say so.
    const refused = sections.slice(sections.indexOf(files) + 1).filter((each) => each.code) as Array<{ error: string; retryAfter?: number }>;
    expect(refused.length).toBeGreaterThan(0);
    // BL-8: the seconds also come as a number, the same as the words say, so the page can count them down.
    for (const section of refused) expect(section.error.includes(`about ${section.retryAfter} seconds`) && typeof section.retryAfter === "number").toBe(true);
    for (const section of refused) expect(section).toMatchObject({ code: "SEARCH_BUSY", reason: "cooldown", error: expect.stringMatching(/^Your last search took too long, so search is paused for you for about \d+ seconds\./) });
    expect(sections.filter((section) => section.code === undefined && section.error)).toEqual([]);
  }, 30_000);

  test("MCP search_documents and search_workspace: a tool error with the code; REST v1: 503", async () => {
    fresh();
    const key = createApiKey(hostile.userId, { name: "Slow", surfaces: "both", grants: [{ module: "files", permission: "read", resourceKind: null, resourceId: null }], expiresInDays: 30 });
    const result = await invokeMcpToolForTests("search_documents", { query: HOSTILE_Q }, key.id);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]!.text)).toEqual({ error: "This search took too long and was stopped. Try more specific words.", code: "SEARCH_TOO_SLOW" });
    // In the cooldown: SEARCH_BUSY, the person's own limit.
    resetMcpLimits();
    const busy = await invokeMcpToolForTests("search_documents", { query: "quarterly" }, key.id);
    expect(JSON.parse(busy.content[0]!.text)).toMatchObject({ error: expect.stringMatching(/^Your last search took too long, so search is paused for you for about (59|60) seconds\. Try more specific words\.$/), code: "SEARCH_BUSY", scope: "person", reason: "cooldown" });
    fresh();
    const rest = await fetch(`${new URL("/api/v1/tools/search_documents", (await import("./support/harness")).origin)}`, {
      method: "POST", headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: HOSTILE_Q })
    });
    expect(rest.status).toBe(503);
    expect(await rest.json()).toEqual({ error: "This search took too long and was stopped. Try more specific words.", code: "SEARCH_TOO_SLOW" });
    resetMcpLimits();
    const restBusy = await fetch(`${new URL("/api/v1/tools/search_documents", (await import("./support/harness")).origin)}`, {
      method: "POST", headers: { Authorization: `Bearer ${key.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ query: "quarterly" })
    });
    expect(restBusy.status).toBe(429);
    expect(Number(restBusy.headers.get("Retry-After"))).toBeGreaterThanOrEqual(55);
    expect(Number(restBusy.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
  }, 30_000);

  test("Reports' Pick from Nook (file search): 503 SEARCH_TOO_SLOW in the same words", async () => {
    fresh();
    const response = await request(`/reports/nook-files?${new URLSearchParams({ q: HOSTILE_Q })}`, {}, hostile);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "This search took too long and was stopped. Try more specific words.", code: "SEARCH_TOO_SLOW" });
  }, 30_000);
});
