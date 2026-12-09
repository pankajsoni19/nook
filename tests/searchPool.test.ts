import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
    // Read-only and query_only: a write fails in the executor, and nothing was written.
    const write = await codeOf(runSearch({ sql: "CREATE TABLE executor_wrote (x)", params: {} }, "a"));
    expect(write).toMatch(/^error .*(readonly|read-only|query_only|attempt to write)/i);
    expect(db.query("SELECT count(*) AS n FROM sqlite_master WHERE name = 'executor_wrote'").get()).toEqual({ n: 0 });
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
      expect(Object.keys(error as object).sort()).toEqual(["code", "name", "retryAfterSeconds", "status"]);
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
    expect(await codeOf(runSearch(ordinary(9), "a"))).toBe("SEARCH_BUSY 429");
    outcomes.push(codeOf(runSearch(ordinary(10), "b")), codeOf(runSearch(ordinary(11), "c")));
    expect(await codeOf(runSearch(ordinary(12), "d"))).toBe("SEARCH_BUSY 503");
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
      expect(await (await request("/health")).json()).toEqual({ status: "ok", searchExecutors: "unavailable" });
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
});
