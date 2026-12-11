import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { db, request } from "./support/harness";

/**
 * T860, amendment 2026-12-10 to D1726: the search executors' lifecycle (server/searchPool.ts,
 * server/searchExecutor.ts) with tasks written here. The searches themselves through the pool are in
 * tests/searchPoolSurfaces.test.ts.
 */
const pool = await import("../server/searchPool");
const { SearchPoolError, configureSearchPoolForTests, runSearch, searchPoolSettingsForTests, searchPoolStateForTests, searchPoolReadyForTests, setSearchExecutorForTests, stopSearchPool, probeSearchExecutorsForTests, searchPoolHealth } = pool;

const before = searchPoolSettingsForTests();
afterEach(() => { setSearchExecutorForTests(null); configureSearchPoolForTests(before); });
afterAll(() => { setSearchExecutorForTests(null); configureSearchPoolForTests(before); });

/** Never ends: stands for a ranked phrase query over dense rows (bun:sqlite cannot interrupt it). */
const HOSTILE = { sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) AS n FROM c", params: {} };
const ordinary = (value: number) => ({ sql: "SELECT $value AS value", params: { value } });

const alive = (pid: number) => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test(safeRead(`/proc/${pid}/status`));
const safeRead = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
async function waitGone(pids: number[], ms = 3_000) {
  const until = Date.now() + ms;
  while (pids.some(alive) && Date.now() < until) await Bun.sleep(10);
  return pids.filter(alive);
}
const codeOf = async (promise: Promise<unknown>) => {
  try { await promise; return "ok"; } catch (error) { return error instanceof SearchPoolError ? `${error.code} ${error.status}` : `error ${(error as Error).message}`; }
};

describe("search executors", () => {
  test("a search runs in an executor process with its own read-only connection and an empty environment", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    expect((await runSearch(ordinary(7), "a")).rows).toEqual([{ value: 7 }]);
    const state = searchPoolStateForTests();
    expect(state.pids).toHaveLength(1);
    expect(state.pids[0]).not.toBe(process.pid);
    const [probe] = await probeSearchExecutorsForTests();
    expect(probe!.envKeys).toEqual([]);
    // A write never runs: a WITH … INSERT is refused by the executor's check (since the check names
    // INSERT and the other write keywords), and behind it the connection is read-only and query_only.
    db.exec("CREATE TABLE IF NOT EXISTS executor_wrote (x)");
    const write = await codeOf(runSearch({ sql: "WITH v(x) AS (SELECT 1) INSERT INTO executor_wrote SELECT x FROM v", params: {} }, "a"));
    expect(write).toMatch(/^error .*(A search runs only a SELECT|readonly|read-only|query_only|attempt to write)/i);
    expect(db.query("SELECT count(*) AS n FROM executor_wrote").get()).toEqual({ n: 0 });
  });

  test("an executor started from a folder holding .env files and a bunfig.toml reads none of them", async () => {
    // Bun loads .env files from the working directory into a child even with `env: {}`, and reads a
    // bunfig.toml there (its preload runs first); the server runs from its own folder, often holding .env.
    const dir = mkdtempSync(join(tmpdir(), "nook-envfile-"));
    try {
      for (const name of [".env", ".env.local", ".env.development", ".env.production", ".env.test"]) {
        writeFileSync(join(dir, name), `NOOK_ENVFILE_MARKER_${name.replace(/\W/g, "_").toUpperCase()}=leaked\n`);
      }
      writeFileSync(join(dir, "preload.ts"), "process.env.NOOK_BUNFIG_MARKER = \"leaked\";\n");
      writeFileSync(join(dir, "bunfig.toml"), "preload = [\"./preload.ts\"]\n");
      const cwd = process.cwd();
      stopSearchPool();
      configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
      process.chdir(dir);
      try {
        await searchPoolReadyForTests();
      } finally {
        process.chdir(cwd);
      }
      expect((await runSearch(ordinary(3), "a")).rows).toEqual([{ value: 3 }]);
      const [probe] = await probeSearchExecutorsForTests();
      expect(probe!.envKeys).toEqual([]);
    } finally {
      // The planted folder goes (the executors started in it keep running; Linux lets a cwd be removed).
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the executor reads every commit made before the search was sent", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    db.exec("CREATE TABLE IF NOT EXISTS pool_ryw (x INTEGER)");
    await searchPoolReadyForTests();
    for (let at = 1; at <= 20; at += 1) {
      db.query("INSERT INTO pool_ryw (x) VALUES (?)").run(at);
      expect((await runSearch({ sql: "SELECT count(*) AS n FROM pool_ryw", params: {} }, "a")).rows).toEqual([{ n: at }]);
    }
  });

  test("the executor imports neither the server's database nor its configuration", () => {
    const transpiler = new Bun.Transpiler({ loader: "ts" });
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const entry of transpiler.scanImports(readFileSync(file, "utf8"))) {
        if (!entry.path.startsWith(".")) continue;
        const base = resolve(dirname(file), entry.path);
        visit([base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((each) => existsSync(each) && !each.endsWith("/"))!);
      }
    };
    const serverDir = fileURLToPath(new URL("../server/", import.meta.url));
    visit(join(serverDir, "searchExecutor.ts"));
    // Its watchdog thread is loaded by URL, not imported: it imports nothing at all.
    expect(readFileSync(join(serverDir, "searchExecutor.ts"), "utf8")).toContain('new Worker(new URL("./searchWatchdog.ts", import.meta.url))');
    expect(transpiler.scanImports(readFileSync(join(serverDir, "searchWatchdog.ts"), "utf8"))).toEqual([]);
    const files = [...seen].map((file) => file.slice(serverDir.length)).sort();
    expect(files).toEqual(["search.ts", "searchExecutor.ts", "searchSnippets.ts", "searchTask.ts"]);
    for (const file of seen) for (const entry of transpiler.scanImports(readFileSync(file, "utf8"))) {
      if (!entry.path.startsWith(".")) expect(entry.path).toBe("bun:sqlite");
    }
  });

  test("a search past its deadline is stopped within it, the server's event loop keeps running, others are served, the executor is replaced", async () => {
    configureSearchPoolForTests({ workers: 2, deadlineMs: 300 });
    await searchPoolReadyForTests();
    const [first] = searchPoolStateForTests().pids;
    let longest = 0;
    let last = performance.now();
    const ticker = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
    const started = performance.now();
    const slow = codeOf(runSearch(HOSTILE, "hostile"));
    await Bun.sleep(20);
    const meanwhile = performance.now();
    expect((await runSearch(ordinary(1), "someone else")).rows).toEqual([{ value: 1 }]);
    expect(performance.now() - meanwhile).toBeLessThan(100);
    expect(await slow).toBe("SEARCH_TOO_SLOW 503");
    const took = performance.now() - started;
    clearInterval(ticker);
    expect(took).toBeGreaterThanOrEqual(290);
    expect(took).toBeLessThan(300 + 150);
    expect(longest).toBeLessThan(50);
    expect(await waitGone([first!])).toEqual([]);
    await searchPoolReadyForTests();
    expect(searchPoolStateForTests().pids).toHaveLength(2);
    expect(searchPoolStateForTests().pids).not.toContain(first);
    // The message never carries rows or time.
    try { await runSearch(HOSTILE, "other hostile"); } catch (error) {
      expect((error as Error).message).toBe("This search took too long and was stopped. Try more specific words.");
      expect(Object.keys(error as object).sort()).toEqual(["code", "name", "reason", "retryAfterSeconds", "status"]);
      expect((error as InstanceType<typeof SearchPoolError>).reason).toBeUndefined();
      expect((error as InstanceType<typeof SearchPoolError>).retryAfterSeconds).toBeUndefined();
    }
  });

  test("after a search that was too slow, that person waits (429) while others search; then they may again", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 150, limits: { cooldownMs: 400 } });
    expect(await codeOf(runSearch(HOSTILE, "a"))).toBe("SEARCH_TOO_SLOW 503");
    const refused = runSearch(ordinary(1), "a").catch((error) => error);
    const error = await refused;
    expect(error).toBeInstanceOf(SearchPoolError);
    // Retry-After: the cooldown left, in whole seconds (rounded up).
    expect([error.code, error.status, error.retryAfterSeconds]).toEqual(["SEARCH_BUSY", 429, 1]);
    // Said as the person's own pause, with its length: not "too many searches are running".
    expect([error.reason, error.message]).toEqual(["cooldown", "Your last search took too long, so search is paused for you for about 1 second. Try more specific words."]);
    expect(await codeOf(runSearch(ordinary(2), "b"))).toBe("ok");
    await Bun.sleep(450);
    expect(await codeOf(runSearch(ordinary(3), "a"))).toBe("ok");
  });

  test("searches a person already has waiting are refused when their search is stopped", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 200 });
    await searchPoolReadyForTests();
    const slow = codeOf(runSearch(HOSTILE, "a"));
    const waiting = codeOf(runSearch(ordinary(1), "a"));
    expect(await slow).toBe("SEARCH_TOO_SLOW 503");
    expect(await waiting).toBe("SEARCH_BUSY 429");
  });

  test("saturation: one running and four waiting per person (429), thirty-two waiting in all (503)", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 2_000, limits: { queuedTotal: 6 } });
    await searchPoolReadyForTests();
    const outcomes: Array<Promise<string>> = [codeOf(runSearch(HOSTILE, "a"))];
    await Bun.sleep(20);
    for (let at = 0; at < 4; at += 1) outcomes.push(codeOf(runSearch(ordinary(at), "a")));
    expect(searchPoolStateForTests().queued).toBe(4);
    const own = await runSearch(ordinary(9), "a").catch((error) => error);
    expect([own.code, own.status, own.reason, own.retryAfterSeconds, own.message]).toEqual(["SEARCH_BUSY", 429, "own_limit", 2, "Your earlier searches are still running. Try again in a few seconds."]);
    outcomes.push(codeOf(runSearch(ordinary(10), "b")), codeOf(runSearch(ordinary(11), "c")));
    const full = await runSearch(ordinary(12), "d").catch((error) => error);
    expect([full.code, full.status, full.reason, full.message]).toEqual(["SEARCH_BUSY", 503, "server_busy", "Too many searches are running. Try again in a moment."]);
    stopSearchPool();
    expect((await Promise.all(outcomes)).every((outcome) => outcome === "error Search stopped")).toBe(true);
    expect(searchPoolStateForTests().queued).toBe(0);
    expect(SEARCH_DEFAULTS.perPerson).toBe(4);
    expect(SEARCH_DEFAULTS.queuedTotal).toBe(32);
  });

  test("a waiting search is dropped when its wait passes the limit (503)", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 3_000, limits: { queueWaitMs: 200 } });
    await searchPoolReadyForTests();
    const slow = runSearch(HOSTILE, "a").catch(() => null);
    await Bun.sleep(20);
    const started = performance.now();
    expect(await codeOf(runSearch(ordinary(1), "b"))).toBe("SEARCH_BUSY 503");
    expect(performance.now() - started).toBeLessThan(400);
    stopSearchPool();
    await slow;
  });

  test("people take turns: the one served longest ago goes next", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 2_000 });
    await searchPoolReadyForTests();
    const order: string[] = [];
    const sleepy = (owner: string, value: number) => runSearch({ sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 200000) SELECT $value AS value, count(*) AS n FROM c", params: { value } }, owner).then(() => { order.push(`${owner}${value}`); });
    const all = [sleepy("a", 1), sleepy("a", 2), sleepy("a", 3), sleepy("b", 1), sleepy("b", 2), sleepy("c", 1)];
    await Promise.all(all);
    expect(order).toEqual(["a1", "b1", "c1", "a2", "b2", "a3"]);
  });

  test("inline: SEARCH_WORKERS=0, inside a transaction (it sees the transaction's writes), same task and result", async () => {
    configureSearchPoolForTests({ workers: 0 });
    expect((await runSearch(ordinary(4), "a")).rows).toEqual([{ value: 4 }]);
    expect(searchPoolStateForTests().pids).toEqual([]);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    db.exec("CREATE TABLE IF NOT EXISTS pool_tx (x INTEGER)");
    db.query("DELETE FROM pool_tx").run();
    const pending = db.transaction(() => {
      db.query("INSERT INTO pool_tx (x) VALUES (1)").run();
      return runSearch({ sql: "SELECT count(*) AS n FROM pool_tx", params: {} }, "a");
    })();
    expect((await pending).rows).toEqual([{ n: 1 }]);
    expect(searchPoolStateForTests().pids).toEqual([]);
  }, 10_000);

  test("an executor that dies during a search: SEARCH_TOO_SLOW, the person's cooldown, their waiting searches refused; repeated deaths hold the next start back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-executor-"));
    const crash = join(dir, "crash.ts");
    writeFileSync(crash, `process.on("message", (m) => { if (m.kind === "open") process.send({ kind: "opened", ok: true }); if (m.kind === "run") process.exit(3); });\nprocess.on("disconnect", () => process.exit(0));\nprocess.send({ kind: "ready" });\n`);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000, limits: { queueWaitMs: 500, respawnBackoffMs: 1_500 } });
    setSearchExecutorForTests(crash);
    const startedBefore = searchPoolStateForTests().started.length;
    const first = codeOf(runSearch(ordinary(1), "a"));
    const waiting = codeOf(runSearch(ordinary(2), "a"));
    expect(await first).toBe("SEARCH_TOO_SLOW 503");
    expect(await waiting).toBe("SEARCH_BUSY 429");
    expect(await codeOf(runSearch(ordinary(3), "a"))).toBe("SEARCH_BUSY 429");
    expect(searchPoolStateForTests().cooldowns).toBe(1);
    expect(await codeOf(runSearch(ordinary(4), "b"))).toBe("SEARCH_TOO_SLOW 503");
    expect(await codeOf(runSearch(ordinary(5), "c"))).toBe("SEARCH_TOO_SLOW 503");
    // Three deaths in a row: the next executor starts 1.5 s later, so this one waits its 0.5 s and is refused.
    expect(await codeOf(runSearch(ordinary(6), "d"))).toBe("SEARCH_BUSY 503");
    expect(searchPoolStateForTests().started.length - startedBefore).toBe(3);
    expect(searchPoolHealth().degraded).toBe(false);
  });

  test("a search sent to an executor whose channel just closed goes back in line and runs on the next one; nothing is left stranded", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-executor-"));
    const marker = join(dir, "second");
    const script = join(dir, "closing.ts");
    const real = fileURLToPath(new URL("../server/searchExecutor.ts", import.meta.url));
    // The first executor opens, then closes its channel while it lives on; the next ones are real.
    writeFileSync(script, `import { existsSync, writeFileSync } from "node:fs";\nif (existsSync(${JSON.stringify(marker)})) await import(${JSON.stringify(real)});\nelse {\n  writeFileSync(${JSON.stringify(marker)}, "");\n  process.on("message", (m) => { if (m.kind === "open") { process.send({ kind: "opened", ok: true }); setTimeout(() => process.disconnect(), 10); } });\n  setInterval(() => {}, 1000);\n  process.send({ kind: "ready" });\n}\n`);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    setSearchExecutorForTests(script);
    await searchPoolReadyForTests();
    const [first] = searchPoolStateForTests().pids;
    await Bun.sleep(150);
    expect(await codeOf(runSearch(ordinary(1), "a"))).toBe("ok");
    expect(await waitGone([first!])).toEqual([]);
    const state = searchPoolStateForTests();
    expect([state.queued, state.running, state.states]).toEqual([0, 0, ["ready"]]);
    expect((await runSearch(ordinary(2), "b")).rows).toEqual([{ value: 2 }]);
  });

  test("executors that cannot start: three failures run searches inline and say so; starting is retried and recovers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-executor-"));
    const marker = join(dir, "start");
    const flaky = join(dir, "flaky.ts");
    const real = fileURLToPath(new URL("../server/searchExecutor.ts", import.meta.url));
    writeFileSync(flaky, `import { existsSync } from "node:fs";\nif (!existsSync(${JSON.stringify(marker)})) process.exit(3);\nawait import(${JSON.stringify(real)});\n`);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 2_000, limits: { retryMs: 300, readyMs: 2_000 } });
    setSearchExecutorForTests(flaky);
    const { captureLogs } = await import("../server/log");
    const logs = captureLogs({ level: "info", format: "json" });
    try {
      // Searches still answer (inline) while executors fail to start.
      expect((await runSearch(ordinary(5), "a")).rows).toEqual([{ value: 5 }]);
      const until = Date.now() + 5_000;
      while (!searchPoolHealth().degraded && Date.now() < until) await Bun.sleep(10);
      expect(searchPoolHealth()).toEqual({ workers: 1, degraded: true });
      // The public health check says nothing about it; the log does (once per try).
      expect(await (await request("/health")).json()).toEqual({ status: "ok" });
      expect((await runSearch(ordinary(6), "a")).rows).toEqual([{ value: 6 }]);
      expect(logs.lines.some((entry) => entry.level === "error" && /could not be started/.test(entry.line))).toBe(true);
      expect(logs.text()).not.toContain("value");
      writeFileSync(marker, "");
      await searchPoolReadyForTests(5_000);
      expect(searchPoolHealth().degraded).toBe(false);
      expect(await (await request("/health")).json()).toEqual({ status: "ok" });
      expect((await runSearch(ordinary(8), "a")).rows).toEqual([{ value: 8 }]);
      expect(searchPoolStateForTests().pids).toHaveLength(1);
    } finally {
      logs.restore();
    }
  }, 20_000);
});

const SEARCH_DEFAULTS = pool.SEARCH_POOL_LIMITS;

describe("defence in depth and what the pool says", () => {
  test("the executor refuses SQL that is not one SELECT (or WITH), or that names PRAGMA, VACUUM, ATTACH or DETACH", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    const dir = mkdtempSync(join(tmpdir(), "nook-refuse-"));
    const refused = [
      "ATTACH ':memory:' AS m", `ATTACH '${join(dir, "new.db")}' AS n2`, "DETACH m", "CREATE TEMP TABLE tt(a)", "CREATE TABLE m.z(a)",
      "PRAGMA writable_schema = ON", "PRAGMA query_only = OFF", "INSERT INTO pool_refused VALUES (2)", `VACUUM INTO '${join(dir, "copy.db")}'`,
      "PRAGMA journal_mode = DELETE", "PRAGMA wal_checkpoint(TRUNCATE)", "SELECT 1 AS x; PRAGMA query_only = OFF",
      "  /* a comment */ pragma optimize", "WITH a AS (SELECT 1) SELECT * FROM a; VACUUM"
    ];
    for (const sql of refused) {
      const outcome = await runSearch({ sql, params: {} }, "a").then(() => "ran", (error: Error) => `${error.name}: ${error.message}`);
      expect({ sql, outcome }).toEqual({ sql, outcome: expect.stringMatching(/^SearchTaskRefused: A search runs only/) });
    }
    expect(existsSync(join(dir, "copy.db")) || existsSync(join(dir, "new.db"))).toBe(false);
    // Its own SQL passes: SELECT and WITH, words like these inside quotes, comments or names.
    for (const sql of ["SELECT 'pragma vacuum' AS x", "WITH a(x) AS (SELECT 1) SELECT x FROM a", "select \"attach\" from (select 1 as \"attach\") -- detach\n"]) {
      expect({ sql, outcome: await codeOf(runSearch({ sql, params: {} }, "a")) }).toEqual({ sql, outcome: "ok" });
    }
  });

  test("the executor's SQL check reads comments and quotes in one pass: a quote inside a comment hides nothing, words inside quotes and names are allowed", async () => {
    const { refusedSearchSql } = await import("../server/searchTask");
    const refused = [
      "SELECT 1 -- it's\n; PRAGMA query_only = OFF; SELECT '",
      "SELECT 1 -- it's\nPRAGMA query_only = OFF --'",
      "SELECT 1 /* ' */; PRAGMA query_only = OFF; SELECT '*/'",
      "SELECT 1 /* \" */ ; ATTACH ':memory:' AS m --\"",
      "SELECT 1 /* [ */; VACUUM; SELECT 1 -- ]",
      "SELECT 1 -- `\n; DETACH m; SELECT '`'",
      "SELECT 1 /* unterminated ' */ ; PRAGMA x"
    ];
    for (const sql of refused) expect({ sql, refused: refusedSearchSql(sql) }).toEqual({ sql, refused: expect.stringMatching(/^A search runs only/) });
    const allowed = [
      "SELECT 'it''s; PRAGMA x' AS a",
      "SELECT \"pragma\", [vacuum], `attach` FROM (SELECT 1 AS \"pragma\", 2 AS [vacuum], 3 AS `attach`)",
      "SELECT 'a -- not a comment; DETACH' AS b -- it's a comment; PRAGMA x",
      "SELECT 1 /* ; PRAGMA x */",
      "SELECT '/* ; VACUUM */' AS c",
      "SELECT \"a\"\"; ATTACH\" FROM t;"
    ];
    for (const sql of allowed) expect({ sql, refused: refusedSearchSql(sql) }).toEqual({ sql, refused: null });
  });

  test("an error from the executor keeps SQLite's name, code and errno, as inline", async () => {
    const bad = { sql: "SELECT * FROM no_such_table_here", params: {} };
    const describe = (error: unknown) => { const { name, message, code, errno } = error as { name: string; message: string; code?: string; errno?: number }; return { name, message, code, errno }; };
    configureSearchPoolForTests({ workers: 0 });
    const inline = await runSearch(bad, "a").then(() => null, describe);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    const executed = await runSearch(bad, "a").then(() => null, describe);
    expect(inline).toEqual({ name: "SQLiteError", message: "no such table: no_such_table_here", code: "SQLITE_ERROR", errno: 1 });
    expect(executed).toEqual(inline);
  });

  test("the deadline warning names the search's own person, no request, and never the query", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 150, limits: { heavyMs: 60_000 } });
    await searchPoolReadyForTests();
    const { captureLogs, withLogContext } = await import("../server/log");
    const logs = captureLogs({ level: "info", format: "json" });
    try {
      // The search is sent from another person's request: its timer must not log under that request.
      const slow = withLogContext({ req: "req-of-someone", user: "someone" }, () => codeOf(runSearch(HOSTILE, "owner-1234567890")));
      expect(await slow).toBe("SEARCH_TOO_SLOW 503");
      const warned = logs.lines.filter((entry) => /passed its deadline/.test(entry.line)).map((entry) => JSON.parse(entry.line) as Record<string, unknown>);
      expect(warned).toHaveLength(1);
      expect(warned[0]!.user).toBe("owner-12");
      expect(warned[0]!.req).toBeUndefined();
      expect(logs.text()).not.toContain("RECURSIVE");
    } finally {
      logs.restore();
    }
  });

  test("Reports: a search a report's instruction runs counts against the person who asked, read as the owner", async () => {
    const { nookBrowseSource } = await import("../server/reports/nookSource");
    configureSearchPoolForTests({ workers: 0 });
    const owners: string[] = [];
    pool.observeSearchTasksForTests((_, owner) => { owners.push(owner); });
    try {
      await nookBrowseSource("report-owner", "instruction-author").call("search_notes", { query: "quarterly" });
      await nookBrowseSource("report-owner").call("search_notes", { query: "quarterly" });
    } finally {
      pool.observeSearchTasksForTests(null);
    }
    expect(owners).toEqual(["instruction-author", "report-owner"]);
  });
});

describe("statements and restarts", () => {
  test("an API key's filter asks the same SQL every time (one cached statement per query and key), and two filters in one statement keep apart", async () => {
    const { reachFilter } = await import("../server/keyResources");
    const reach = (ids: string[]) => ({ kinds: new Map([["note", new Set(ids)]]) }) as Parameters<typeof reachFilter>[0];
    const first = reachFilter(reach(["a", "b"]), { note: "n.id", folder: "n.folder_id" });
    const again = reachFilter(reach(["a", "b"]), { note: "n.id", folder: "n.folder_id" });
    expect(again).toEqual(first);
    const other = reachFilter(reach(["c"]), { note: "n.id" });
    expect(Object.keys(other.params)).not.toEqual(Object.keys(first.params));
    // Merged into one statement, each binds its own ids.
    db.exec("CREATE TABLE IF NOT EXISTS pool_reach (id TEXT)");
    db.query("DELETE FROM pool_reach").run();
    for (const id of ["a", "b", "c", "d"]) db.query("INSERT INTO pool_reach (id) VALUES (?)").run(id);
    const both = `SELECT id FROM pool_reach n WHERE ${first.sql.replace("n.folder_id", "n.id")} OR ${other.sql} ORDER BY id`;
    expect(db.query(both).all({ ...first.params, ...other.params } as never)).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
  });

  test("an API key's filter names: 128 bits of SHA-256, and a name taken by another value in the same filter gets a suffix (a forced collision)", async () => {
    const { reachFilter, setReachHashForTests } = await import("../server/keyResources");
    const reach = new Map([["note", new Set(["a", "b"])], ["folder", new Set(["f1"])]]);
    const filter = () => reachFilter({ kinds: reach } as Parameters<typeof reachFilter>[0], { note: "n.id", folder: "n.folder_id" });
    const names = Object.keys(filter().params);
    expect(names).toHaveLength(2);
    for (const name of names) expect(name).toMatch(/^keyReach_[0-9a-f]{32}$/);
    // Every name hashes the same: each list keeps its own name and value, in the same way every time.
    setReachHashForTests(() => "0".repeat(32));
    try {
      const forced = filter();
      expect(forced).toEqual(filter());
      expect(forced.params).toEqual({ [`keyReach_${"0".repeat(32)}`]: JSON.stringify(["a", "b"]), [`keyReach_${"0".repeat(32)}_2`]: JSON.stringify(["f1"]) });
      expect(forced.sql).toBe(`(n.id IN (SELECT value FROM json_each($keyReach_${"0".repeat(32)})) OR n.folder_id IN (SELECT value FROM json_each($keyReach_${"0".repeat(32)}_2)))`);
    } finally {
      setReachHashForTests(null);
    }
  });

  test("stopping the pool while executors could not start lets the next search start them again", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-executor-"));
    const never = join(dir, "never.ts");
    writeFileSync(never, "process.exit(1);\n");
    setSearchExecutorForTests(never);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000, limits: { retryMs: 60_000, readyMs: 1_000 } });
    expect(await codeOf(runSearch(ordinary(1), "a"))).toBe("ok");
    const until = Date.now() + 5_000;
    while (!searchPoolHealth().degraded && Date.now() < until) await Bun.sleep(10);
    expect(searchPoolHealth().degraded).toBe(true);
    stopSearchPool();
    setSearchExecutorForTests(null);
    expect(searchPoolHealth().degraded).toBe(false);
    await searchPoolReadyForTests(5_000);
    expect((await runSearch(ordinary(2), "a")).rows).toEqual([{ value: 2 }]);
    expect(searchPoolStateForTests().pids).toHaveLength(1);
  });
});

describe("no executor outlives the pool", () => {
  test("200 searches stopped at their deadline: live executors stay within the pool size, descriptors and memory flat, none alive after stopSearchPool", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 15, limits: { cooldownMs: 0, queueWaitMs: 2_000 } });
    await searchPoolReadyForTests();
    const fds = () => readdirSync("/proc/self/fd").length;
    const rss = () => process.memoryUsage().rss;
    const fdsBefore = fds();
    const rssBefore = rss();
    const startedBefore = searchPoolStateForTests().started.length;
    let maxLive = 0;
    for (let cycle = 0; cycle < 200; cycle += 1) {
      expect(await codeOf(runSearch(HOSTILE, `owner ${cycle}`))).toBe("SEARCH_TOO_SLOW 503");
      if (cycle % 20 === 0) maxLive = Math.max(maxLive, searchPoolStateForTests().started.filter(alive).length);
    }
    await searchPoolReadyForTests();
    const all = searchPoolStateForTests().started;
    expect(all.length - startedBefore).toBeGreaterThanOrEqual(200);
    expect(await waitGone(all.slice(0, -2), 3_000)).toEqual([]);
    expect(maxLive).toBeLessThanOrEqual(2);
    expect(fds() - fdsBefore).toBeLessThan(20);
    expect(rss() - rssBefore).toBeLessThan(64 * 1024 * 1024);
    stopSearchPool();
    expect(await waitGone(searchPoolStateForTests().started)).toEqual([]);
  }, 60_000);

  /** A stand-in server: starts a real executor, opens a database, sends it a never-ending search with `deadlineMs`, prints its pid. */
  async function busyExecutor(deadlineMs: number) {
    const dir = mkdtempSync(join(tmpdir(), "nook-watchdog-"));
    const script = join(dir, "parent.ts");
    const executor = fileURLToPath(new URL("../server/searchExecutor.ts", import.meta.url));
    writeFileSync(script, `import { Database } from "bun:sqlite";
const path = ${JSON.stringify(join(dir, "w.db"))};
new Database(path, { create: true }).exec("PRAGMA journal_mode = WAL; CREATE TABLE t (x)");
const child = Bun.spawn([process.execPath, ${JSON.stringify(executor)}], { env: {}, stdio: ["ignore", "ignore", "inherit"], ipc: (message) => {
  if (message.kind === "ready") child.send({ kind: "open", path });
  if (message.kind === "opened") { child.send({ kind: "run", id: 1, task: ${JSON.stringify(HOSTILE)}, deadlineMs: ${deadlineMs} }); console.log(child.pid); }
} });
await Bun.sleep(60_000);
`);
    const parent = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "inherit" });
    const { value } = await parent.stdout.getReader().read();
    return { parent, child: Number(new TextDecoder().decode(value).trim()) };
  }

  test("an executor inside a statement exits within ~1 s when the server process is killed (its watchdog thread)", async () => {
    const { parent, child } = await busyExecutor(60_000);
    await Bun.sleep(300);
    expect(alive(child)).toBe(true);
    parent.kill("SIGKILL");
    await parent.exited;
    const killed = performance.now();
    expect(await waitGone([child], 3_000)).toEqual([]);
    expect(performance.now() - killed).toBeLessThan(1_500);
  });

  test("an executor whose search runs 2 s past its deadline kills itself, even when the server cannot", async () => {
    const { parent, child } = await busyExecutor(200);
    const started = performance.now();
    try {
      expect(await waitGone([child], 5_000)).toEqual([]);
      const took = performance.now() - started;
      expect(took).toBeGreaterThan(2_000);
      expect(took).toBeLessThan(3_500);
    } finally {
      parent.kill("SIGKILL");
    }
  });

  test("an executor exits when its watchdog thread ends (an error or an exit), so the pool replaces it; the watchdog's clock is monotonic", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-watchdog-end-"));
    const script = join(dir, "executor.ts");
    const executor = fileURLToPath(new URL("../server/searchExecutor.ts", import.meta.url));
    writeFileSync(script, `const watchdog = (await import(${JSON.stringify(executor)})).watchdogForTests;\nif (watchdog) setTimeout(() => watchdog.terminate(), 200);\n`);
    const child = Bun.spawn([process.execPath, script], { ipc: () => {}, env: {}, stdio: ["ignore", "ignore", "inherit"] });
    try {
      const code = await Promise.race([child.exited, Bun.sleep(3_000).then(() => "alive")]);
      expect(code).not.toBe("alive");
      expect(code).not.toBe(0);
    } finally {
      child.kill("SIGKILL");
    }
    // Deadlines are measured on a clock a wall-clock change cannot move.
    for (const file of ["../server/searchWatchdog.ts", "../server/searchExecutor.ts"]) {
      expect(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8")).not.toMatch(/Date\.now\(/);
    }
  });

  test("an idle executor exits when the server process is killed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nook-parent-"));
    const script = join(dir, "parent.ts");
    const executor = fileURLToPath(new URL("../server/searchExecutor.ts", import.meta.url));
    writeFileSync(script, `const child = Bun.spawn([process.execPath, ${JSON.stringify(executor)}], { ipc: () => {}, env: {}, stdio: ["ignore", "ignore", "inherit"] });\nconsole.log(child.pid);\nawait Bun.sleep(60_000);\n`);
    const parent = Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "inherit" });
    const reader = parent.stdout.getReader();
    const { value } = await reader.read();
    const child = Number(new TextDecoder().decode(value).trim());
    await Bun.sleep(200);
    expect(alive(child)).toBe(true);
    parent.kill("SIGKILL");
    await parent.exited;
    expect(await waitGone([child])).toEqual([]);
  });
});

describe("over HTTP", () => {
  test("a request that waits for the pool keeps its connection past the server's idle limit and hears its 503; a waiting search is refused after 3 s", async () => {
    const { serveRequest } = await import("../server/longRequests");
    configureSearchPoolForTests({ workers: 1, deadlineMs: 6_000, limits: { heavyMs: 60_000 } });
    await searchPoolReadyForTests();
    // Bun closes a connection silent for its idle limit (checked every few seconds): here 1 s, so ~4 s.
    const server = Bun.serve({
      port: 0,
      idleTimeout: 1,
      fetch: (request, bun) => serveRequest(request, bun, async () => {
        const owner = new URL(request.url).searchParams.get("owner")!;
        try {
          await runSearch(owner === "hostile" ? HOSTILE : ordinary(1), owner);
          return Response.json({ ok: true });
        } catch (error) {
          if (!(error instanceof SearchPoolError)) throw error;
          return Response.json({ code: error.code }, { status: error.status });
        }
      }, 1)
    });
    const answer = async (owner: string) => {
      const started = performance.now();
      try {
        const response = await fetch(`http://127.0.0.1:${server.port}/?owner=${owner}`);
        return { status: response.status, code: ((await response.json()) as { code?: string }).code, ms: performance.now() - started };
      } catch (error) {
        return { status: 0, code: (error as Error).message, ms: performance.now() - started };
      }
    };
    try {
      const hostile = answer("hostile");
      await Bun.sleep(100);
      const waiting = await answer("someone");
      expect(waiting.status).toBe(503);
      expect(waiting.code).toBe("SEARCH_BUSY");
      expect(waiting.ms).toBeGreaterThanOrEqual(2_900);
      expect(waiting.ms).toBeLessThan(3_600);
      const stopped = await hostile;
      expect(stopped.code).toBe("SEARCH_TOO_SLOW");
      expect(stopped.status).toBe(503);
      expect(stopped.ms).toBeGreaterThanOrEqual(5_900);
    } finally {
      server.stop(true);
    }
  }, 20_000);

  test("once answered, a kept-alive connection whose idle limit a search raised has the server's own limit again", async () => {
    const { serveRequest, allowRequestIdle } = await import("../server/longRequests");
    // Idle limit 1 s (Bun closes within a few seconds); the search raised it to 30 s.
    const server = Bun.serve({
      port: 0,
      idleTimeout: 1,
      fetch: (request, bun) => serveRequest(request, bun, async () => {
        if (new URL(request.url).pathname === "/raise") allowRequestIdle(30_000);
        await Bun.sleep(5);
        return new Response("ok");
      }, 1)
    });
    // A raw keep-alive connection: one request, then silence; how long until Bun closes it.
    const closedAfter = (path: string) => new Promise<number>((resolve) => {
      const started = Date.now();
      const give = setTimeout(() => resolve(99_999), 12_000);
      void Bun.connect({ hostname: "127.0.0.1", port: server.port!, socket: {
        open(socket) { socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`); },
        data() {},
        close() { clearTimeout(give); resolve(Date.now() - started); },
        error() { clearTimeout(give); resolve(-1); }
      } });
    });
    try {
      const [plain, raised] = await Promise.all([closedAfter("/plain"), closedAfter("/raise")]);
      expect(plain).toBeGreaterThan(0);
      expect(plain).toBeLessThan(8_000);
      expect(raised).toBeGreaterThan(0);
      expect(raised).toBeLessThan(8_000);
    } finally {
      server.stop(true);
    }
  }, 20_000);
});
