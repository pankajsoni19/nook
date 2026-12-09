import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { db } from "./support/harness";

/**
 * T861, amendment 2026-12-10 to D1726: fairness of the search executors (server/searchPool.ts) under
 * people whose searches use a lot of executor time: heavy people, the executor kept for the others,
 * stopping a heavy search early for a waiting one, the escalating cooldown, Retry-After, and searches
 * whose caller went away. Times are scaled down with the deadline (1 s here, 10 s by default).
 */
const pool = await import("../server/searchPool");
const { SearchPoolError, configureSearchPoolForTests, runSearch, searchPoolSettingsForTests, searchPoolReadyForTests, searchPoolStateForTests, searchPoolErrorResponse, setSearchPoolClockForTests, stopSearchPool } = pool;
const before = searchPoolSettingsForTests();
afterEach(() => { setSearchPoolClockForTests(null); configureSearchPoolForTests(before); });
afterAll(() => { setSearchPoolClockForTests(null); configureSearchPoolForTests(before); });

/** Never ends: stands for a ranked phrase query over dense rows. */
const HOSTILE = { sql: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) AS n FROM c", params: {} };
const counting = (n: number) => ({ sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < ${n}) SELECT count(*) AS n FROM c`, params: {} });
const ordinary = { sql: "SELECT 1 AS one", params: {} };

/** A count that takes about `targetMs` on this machine (a search that ends just under the deadline). */
function calibrate(targetMs: number) {
  let n = 200_000;
  for (;;) {
    const started = performance.now();
    db.query(counting(n).sql).get();
    const ms = performance.now() - started;
    if (ms > 50) return Math.round(n * targetMs / ms);
    n *= 4;
  }
}

const outcome = (error: unknown) => error instanceof SearchPoolError ? `${error.code} ${error.status}` : `error ${(error as Error).message}`;
const codeOf = async (promise: Promise<unknown>) => { try { await promise; return "ok"; } catch (error) { return outcome(error); } };
const alive = (pid: number) => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test((() => { try { return readFileSync(`/proc/${pid}/status`, "utf8"); } catch { return ""; } })());

/** Scaled: deadline 1 s, heavy past 200 ms of executor time in 6 s, a 2 s cooldown. */
const SCALED = { workers: 2, deadlineMs: 1_000, limits: { heavyMs: 200, budgetWindowMs: 6_000, cooldownMs: 2_000 } };

async function siege(attackers: number, runForMs: number) {
  configureSearchPoolForTests(SCALED);
  await searchPoolReadyForTests();
  const nearDeadline = counting(calibrate(750));
  let stop = false;
  const attackerOutcomes: Record<string, number> = {};
  // Each attacker keeps its own line full: one running and a few waiting, again as soon as they end.
  const loops = Array.from({ length: attackers }, async (_, index) => {
    while (!stop) {
      const batch = Array.from({ length: 3 }, () => codeOf(runSearch(nearDeadline, `attacker-${index}`)));
      for (const each of await Promise.all(batch)) attackerOutcomes[each] = (attackerOutcomes[each] ?? 0) + 1;
      await Bun.sleep(5);
    }
  });
  await Bun.sleep(100);
  const victims: Array<Promise<{ result: string; ms: number }>> = [];
  const until = Date.now() + runForMs;
  for (let at = 0; Date.now() < until; at += 1) {
    const started = performance.now();
    victims.push(codeOf(runSearch(ordinary, `victim-${at % 5}`)).then((result) => ({ result, ms: performance.now() - started })));
    await Bun.sleep(150);
  }
  const answers = await Promise.all(victims);
  stop = true;
  await Promise.all(loops);
  const ms = answers.map((answer) => answer.ms).sort((left, right) => left - right);
  return {
    refused: answers.filter((answer) => answer.result !== "ok").length,
    total: answers.length,
    p50: ms[Math.floor(ms.length / 2)]!,
    max: ms[ms.length - 1]!,
    attackerOutcomes
  };
}

describe("fairness under people who use a lot of executor time", () => {
  for (const attackers of [4, 6, 8]) {
    test(`${attackers} accounts whose searches end just under the deadline: ordinary searches are never refused and wait little`, async () => {
      const result = await siege(attackers, 4_000);
      expect(result.total).toBeGreaterThan(20);
      expect(result.refused).toBe(0);
      // At worst fresh attackers hold the kept executor in turn until each is heavy (200 ms), then
      // are stopped and the executor replaced: within the deadline.
      expect(result.max).toBeLessThan(1_000);
      expect(result.p50).toBeLessThan(100);
      // The attackers were stopped early or refused, not served at will.
      expect((result.attackerOutcomes["SEARCH_TOO_SLOW 503"] ?? 0) + (result.attackerOutcomes["SEARCH_BUSY 429"] ?? 0) + (result.attackerOutcomes["SEARCH_BUSY 503"] ?? 0)).toBeGreaterThan(0);
    }, 30_000);
  }

  test("two attackers fire at the same moment and take both executors: a waiting search runs once one is heavy; the one that started last is stopped", async () => {
    configureSearchPoolForTests(SCALED);
    await searchPoolReadyForTests();
    const first = codeOf(runSearch(HOSTILE, "attacker-1"));
    const second = codeOf(runSearch(HOSTILE, "attacker-2"));
    expect(searchPoolStateForTests().states).toEqual(["busy", "busy"]);
    await Bun.sleep(20);
    const started = performance.now();
    expect(await codeOf(runSearch(ordinary, "victim"))).toBe("ok");
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(150);
    expect(waited).toBeLessThan(600);
    // The one that started last was stopped early (with its cooldown); the other ran to its deadline.
    expect(await second).toBe("SEARCH_TOO_SLOW 503");
    expect(await first).toBe("SEARCH_TOO_SLOW 503");
    expect(await codeOf(runSearch(ordinary, "attacker-2"))).toBe("SEARCH_BUSY 429");
  }, 10_000);

  test("heavy people together hold at most one executor of two: one is kept for the others", async () => {
    configureSearchPoolForTests({ ...SCALED, deadlineMs: 3_000 });
    await searchPoolReadyForTests();
    // Both become heavy with one search of 300 ms each.
    const short = counting(calibrate(300));
    await Promise.all([runSearch(short, "heavy-1"), runSearch(short, "heavy-2")]);
    expect(searchPoolStateForTests().heavy).toEqual(["heavy-1", "heavy-2"]);
    const one = codeOf(runSearch(HOSTILE, "heavy-1"));
    const other = codeOf(runSearch(HOSTILE, "heavy-2"));
    await Bun.sleep(50);
    expect(searchPoolStateForTests().states.sort()).toEqual(["busy", "ready"]);
    expect(searchPoolStateForTests().queued).toBe(1);
    const started = performance.now();
    expect(await codeOf(runSearch(ordinary, "someone"))).toBe("ok");
    expect(performance.now() - started).toBeLessThan(100);
    stopSearchPool();
    await Promise.all([one, other]);
  }, 15_000);

  test("with one executor nothing is kept back: a heavy search runs while nobody else waits", async () => {
    configureSearchPoolForTests({ ...SCALED, workers: 1 });
    await searchPoolReadyForTests();
    await runSearch(counting(calibrate(300)), "heavy");
    expect(searchPoolStateForTests().heavy).toEqual(["heavy"]);
    expect(await codeOf(runSearch(ordinary, "heavy"))).toBe("ok");
  }, 10_000);
});

describe("cooldown", () => {
  test("escalates for repeated searches stopped as too slow: 20 s, 60 s, 180 s, again from 20 s after ten quiet minutes; Retry-After is what is left", async () => {
    let clock = 1_000_000;
    setSearchPoolClockForTests(() => clock);
    configureSearchPoolForTests({ workers: 1, deadlineMs: 100, limits: { cooldownMs: 20_000 } });
    const refusal = async () => {
      try { await runSearch(ordinary, "a"); } catch (error) { return error as InstanceType<typeof SearchPoolError>; }
      throw new Error("not refused");
    };
    const cooldowns: number[] = [];
    for (const wait of [0, 20_001, 60_001, 180_001]) {
      clock += wait;
      expect(await codeOf(runSearch(HOSTILE, "a"))).toBe("SEARCH_TOO_SLOW 503");
      const error = await refusal();
      expect([error.code, error.status]).toEqual(["SEARCH_BUSY", 429]);
      cooldowns.push(error.retryAfterSeconds!);
    }
    expect(cooldowns).toEqual([20, 60, 180, 180]);
    clock += 100_000;
    const left = await refusal();
    expect(left.retryAfterSeconds).toBe(80);
    expect(searchPoolErrorResponse(left).headers).toEqual({ "Retry-After": "80" });
    // Ten minutes with none stopped after the cooldown: the count starts again.
    clock += 80_000 + 600_000;
    expect(await codeOf(runSearch(HOSTILE, "a"))).toBe("SEARCH_TOO_SLOW 503");
    expect((await refusal()).retryAfterSeconds).toBe(20);
    // Someone else's history is not theirs.
    expect(await codeOf(runSearch(HOSTILE, "b"))).toBe("SEARCH_TOO_SLOW 503");
    try { await runSearch(ordinary, "b"); } catch (error) { expect((error as InstanceType<typeof SearchPoolError>).retryAfterSeconds).toBe(20); }
  }, 15_000);
});

describe("a caller that goes away", () => {
  test("a waiting search is dropped when its signal aborts", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 3_000, limits: { heavyMs: 60_000 } });
    await searchPoolReadyForTests();
    const hostile = codeOf(runSearch(HOSTILE, "a"));
    const controller = new AbortController();
    const waiting = codeOf(runSearch(ordinary, "b", { signal: controller.signal }));
    await Bun.sleep(20);
    expect(searchPoolStateForTests().queued).toBe(1);
    const started = performance.now();
    controller.abort();
    expect(await waiting).toBe("SEARCH_BUSY 503");
    expect(performance.now() - started).toBeLessThan(50);
    expect(searchPoolStateForTests().queued).toBe(0);
    stopSearchPool();
    await hostile;
  });

  test("a running search's executor is stopped when its signal aborts, with no cooldown", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    await searchPoolReadyForTests();
    const [pid] = searchPoolStateForTests().pids;
    const controller = new AbortController();
    const running = codeOf(runSearch(HOSTILE, "a", { signal: controller.signal }));
    await Bun.sleep(50);
    controller.abort();
    expect(await running).toBe("SEARCH_BUSY 503");
    const until = Date.now() + 2_000;
    while (alive(pid!) && Date.now() < until) await Bun.sleep(10);
    expect(alive(pid!)).toBe(false);
    expect(searchPoolStateForTests().cooldowns).toBe(0);
    expect(await codeOf(runSearch(ordinary, "a"))).toBe("ok");
  });

  test("over HTTP: a client that closes its request stops its search (the request's own signal)", async () => {
    const { serveRequest } = await import("../server/longRequests");
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000 });
    await searchPoolReadyForTests();
    const [pid] = searchPoolStateForTests().pids;
    let settled = "";
    const server = Bun.serve({
      port: 0,
      fetch: (request, bun) => serveRequest(request, bun, async () => {
        settled = await codeOf(runSearch(HOSTILE, "a"));
        return new Response(settled);
      })
    });
    try {
      const controller = new AbortController();
      const client = fetch(`http://127.0.0.1:${server.port}/`, { signal: controller.signal }).catch(() => "aborted");
      await Bun.sleep(150);
      expect(searchPoolStateForTests().states).toEqual(["busy"]);
      controller.abort();
      expect(await client).toBe("aborted");
      const until = Date.now() + 2_000;
      while (alive(pid!) && Date.now() < until) await Bun.sleep(10);
      expect(alive(pid!)).toBe(false);
      expect(settled).toBe("SEARCH_BUSY 503");
    } finally {
      server.stop(true);
    }
  });
});
