import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { db } from "./support/harness";

/**
 * T861, amendment 2026-12-10 to D1726: fairness of the search executors (server/searchPool.ts) under
 * people whose searches use a lot of executor time: heavy people, the executor kept for the others,
 * stopping a heavy search early for a waiting one (SEARCH_BUSY, no cooldown), the escalating cooldown
 * (deadlines only), Retry-After, and searches whose caller went away. Times are scaled down with the
 * deadline (1 s here, 10 s by default).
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

/**
 * Makes `owner` heavy: searches of about `targetMs` as `owner` until the pool counts the person heavy
 * (at most 5 s, within the scaled 6 s window). `calibrate` times the count in this process, and on a loaded
 * machine one sample can be far off, so a "700 ms" search sometimes ran under the 500 ms that makes a person
 * heavy (the heavy list was [] when read once). Each round is resized by what the executor itself took, and
 * the returned function sizes later searches the same way.
 */
async function makeHeavy(owner: string, targetMs: number) {
  let n = calibrate(targetMs);
  let perMs = n / targetMs;
  const until = Date.now() + 5_000;
  for (;;) {
    const started = performance.now();
    await runSearch(counting(n), owner);
    perMs = n / (performance.now() - started);
    if (searchPoolStateForTests().heavy.includes(owner)) return (ms: number) => counting(Math.round(perMs * ms));
    if (Date.now() > until) throw new Error(`${owner} is not heavy after 5 s of searches`);
    n = Math.round(perMs * targetMs);
  }
}

const outcome = (error: unknown) => error instanceof SearchPoolError ? `${error.code} ${error.status}` : `error ${(error as Error).message}`;
const codeOf = async (promise: Promise<unknown>) => { try { await promise; return "ok"; } catch (error) { return outcome(error); } };
const alive = (pid: number) => existsSync(`/proc/${pid}`) && !/^State:\s+Z/m.test((() => { try { return readFileSync(`/proc/${pid}/status`, "utf8"); } catch { return ""; } })());

/** Scaled by a tenth: deadline 1 s, heavy past 500 ms of executor time in 6 s, stopped early after 100 ms of its own once a waiter waited 40 ms, a 2 s cooldown. */
const SCALED = { workers: 2, deadlineMs: 1_000, limits: { heavyMs: 500, budgetWindowMs: 6_000, preemptAfterMs: 100, preemptGraceMs: 40, cooldownMs: 2_000 } };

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
  const victims: Array<Promise<{ result: string; ms: number; at: number }>> = [];
  const from = performance.now();
  const until = Date.now() + runForMs;
  for (let at = 0; Date.now() < until; at += 1) {
    const started = performance.now();
    victims.push(codeOf(runSearch(ordinary, `victim-${at % 5}`)).then((result) => ({ result, ms: performance.now() - started, at: started - from })));
    await Bun.sleep(150);
  }
  const answers = await Promise.all(victims);
  stop = true;
  await Promise.all(loops);
  const ms = answers.map((answer) => answer.ms).sort((left, right) => left - right);
  return {
    refused: answers.filter((answer) => answer.result !== "ok").length,
    lastRefusedAt: Math.max(0, ...answers.filter((answer) => answer.result !== "ok").map((answer) => answer.at)),
    total: answers.length,
    p50: ms[Math.floor(ms.length / 2)]!,
    max: ms[ms.length - 1]!,
    attackerOutcomes
  };
}

describe("fairness under people who use a lot of executor time", () => {
  for (const attackers of [4, 6, 8]) {
    test(`${attackers} accounts whose searches end just under the deadline: ordinary searches wait little and are refused only while fresh accounts take their first turns`, async () => {
      const result = await siege(attackers, 4_000);
      expect(result.total).toBeGreaterThan(20);
      // A fresh account is not heavy until its search has run 500 ms (5 s unscaled), and nobody
      // waiting can tell it from another person: two at a time hold both executors that long. With
      // up to six that ends within the 1 s wait; eight queued at once can outlast it for the first
      // searches (attackers / executors × 500 ms), never later.
      if (attackers <= 6) expect(result.refused).toBe(0);
      else {
        expect(result.refused).toBeLessThanOrEqual(3);
        expect(result.lastRefusedAt).toBeLessThan(attackers / 2 * 500);
      }
      expect(result.max).toBeLessThan(1_100);
      // Eight fresh accounts at once queue ordinary searches behind their first turns: a higher median (20–40 ms idle, 70–200 ms under CPU load).
      expect(result.p50).toBeLessThan(attackers <= 6 ? 100 : 300);
      // The attackers were stopped early (SEARCH_BUSY 503, never a strike for that) or refused, not served at will.
      expect((result.attackerOutcomes["SEARCH_BUSY 429"] ?? 0) + (result.attackerOutcomes["SEARCH_BUSY 503"] ?? 0)).toBeGreaterThan(0);
      console.log(`siege ${attackers}: ${result.total} ordinary, ${result.refused} refused (last at ${result.lastRefusedAt.toFixed(0)} ms), p50 ${result.p50.toFixed(0)} ms, max ${result.max.toFixed(0)} ms, attackers ${JSON.stringify(result.attackerOutcomes)}`);
    }, 30_000);
  }

  test("two attackers fire at the same moment and take both executors: a waiting search runs once one is heavy; one is stopped early as busy, with no cooldown, its waiting search kept", async () => {
    configureSearchPoolForTests(SCALED);
    await searchPoolReadyForTests();
    const asError = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as InstanceType<typeof SearchPoolError>);
    const attacks = { "attacker-1": asError(runSearch(HOSTILE, "attacker-1")), "attacker-2": asError(runSearch(HOSTILE, "attacker-2")) };
    expect(searchPoolStateForTests().states).toEqual(["busy", "busy"]);
    await Bun.sleep(20);
    const started = performance.now();
    const victim = codeOf(runSearch(ordinary, "victim"));
    // Each attacker's next search waits in line behind its running one.
    await Bun.sleep(280);
    const next = { "attacker-1": codeOf(runSearch(ordinary, "attacker-1")), "attacker-2": codeOf(runSearch(ordinary, "attacker-2")) };
    expect(await victim).toBe("ok");
    const waited = performance.now() - started;
    expect(waited).toBeGreaterThanOrEqual(400);
    expect(waited).toBeLessThan(900);
    // One was stopped early (both started together and are heavy at once): busy, try again in 2 s,
    // no strike, no cooldown, its person's waiting search still in line.
    const first = await Promise.race([attacks["attacker-1"].then((error) => ["attacker-1", error] as const), attacks["attacker-2"].then((error) => ["attacker-2", error] as const)]);
    const early = first[0];
    const late = early === "attacker-1" ? "attacker-2" : "attacker-1";
    const stopped = first[1]!;
    expect([stopped.code, stopped.status, stopped.retryAfterSeconds]).toEqual(["SEARCH_BUSY", 503, 2]);
    expect(searchPoolErrorResponse(stopped).headers).toEqual({ "Retry-After": "2" });
    expect(searchPoolStateForTests().cooldowns).toBe(0);
    expect(searchPoolStateForTests().queued).toBe(2);
    // The other ran to its deadline: that is a strike, and its waiting search is refused.
    expect((await attacks[late])?.code).toBe("SEARCH_TOO_SLOW");
    expect(await next[late]).toBe("SEARCH_BUSY 429");
    expect(await next[early]).toBe("ok");
    expect(await codeOf(runSearch(ordinary, early))).toBe("ok");
  }, 10_000);

  test("a heavy person's search is not stopped early before it has run preemptAfterMs itself", async () => {
    // Two executors (with one nothing is ever stopped early), no grace: only preemptAfterMs holds the stop back.
    configureSearchPoolForTests({ workers: 2, deadlineMs: 5_000, limits: { heavyMs: 400, preemptAfterMs: 1_000, preemptGraceMs: 0 } });
    await searchPoolReadyForTests();
    const sized = await makeHeavy("h", 500);
    expect(searchPoolStateForTests().heavy).toEqual(["h"]);
    const heavyOne = codeOf(runSearch(sized(300), "h"));
    // The second executor is held by someone who is not heavy (a 250 ms search, under the 400 ms that makes a person heavy).
    const lightLong = codeOf(runSearch(sized(250), "light"));
    await Bun.sleep(20);
    expect(searchPoolStateForTests().states).toEqual(["busy", "busy"]);
    expect(searchPoolStateForTests().heavy).toEqual(["h"]);
    // A search waits with both executors busy: the heavy search has not run 1 s, so it is not stopped.
    expect(await codeOf(runSearch(ordinary, "other"))).toBe("ok");
    expect(await heavyOne).toBe("ok");
    expect(await lightLong).toBe("ok");
  }, 15_000);

  /**
   * D1751 (review of the reserve): two light people sending cheap searches in step kept one executor
   * busy for a millisecond at a time, and each time the other one's search waited behind it, the heavy
   * person's long search on the other executor was stopped, though the waiter would have been served a
   * millisecond later. Now a waiter must wait the grace (40 ms scaled) with no executor free first.
   */
  for (const pauseMs of [5, 30, 100]) {
    test(`a heavy person's long searches finish while two light people search every ${pauseMs} ms; the light ones are never refused and wait less than the grace`, async () => {
      configureSearchPoolForTests(SCALED);
      await searchPoolReadyForTests();
      const sized = await makeHeavy("H", 700);
      const long = sized(400);
      const heavy: Record<string, number> = {};
      const light: Record<string, number> = {};
      let longestLightMs = 0;
      let stop = false;
      const lights = ["L0", "L1"].map(async (owner) => {
        while (!stop) {
          const started = performance.now();
          const result = await codeOf(runSearch(ordinary, owner));
          longestLightMs = Math.max(longestLightMs, performance.now() - started);
          light[result] = (light[result] ?? 0) + 1;
          await Bun.sleep(pauseMs);
        }
      });
      for (let loop = 0; loop < 10; loop += 1) {
        const result = await codeOf(runSearch(long, "H"));
        heavy[result] = (heavy[result] ?? 0) + 1;
        if (result !== "ok") await Bun.sleep(50);
      }
      stop = true;
      await Promise.all(lights);
      console.log(`heavy + two light at ${pauseMs} ms: heavy ${JSON.stringify(heavy)}, light ${JSON.stringify(light)}, longest light ${longestLightMs.toFixed(0)} ms`);
      // Without the grace H finished 1 of 15–29; a stop now needs a light search to wait 40 ms behind a 1 ms one.
      expect(heavy.ok ?? 0).toBeGreaterThanOrEqual(8);
      expect(Object.keys(light)).toEqual(["ok"]);
      expect(longestLightMs).toBeLessThan(40 + 110);
    }, 30_000);
  }

  test("a light search that waits past the grace behind two long searches still gets the heavy one stopped, at the grace", async () => {
    configureSearchPoolForTests({ ...SCALED, deadlineMs: 3_000 });
    await searchPoolReadyForTests();
    const sized = await makeHeavy("H", 700);
    expect(searchPoolStateForTests().heavy).toEqual(["H"]);
    let stoppedAt = 0;
    const heavyOne = codeOf(runSearch(sized(1_500), "H")).then((result) => { stoppedAt = performance.now(); return result; });
    await Bun.sleep(120);
    // Someone who is not heavy holds the other executor for 400 ms (under the 500 ms that makes a person heavy).
    const lightLong = codeOf(runSearch(sized(400), "M"));
    await Bun.sleep(20);
    expect(searchPoolStateForTests().states).toEqual(["busy", "busy"]);
    const waitedFrom = performance.now();
    const waiter = codeOf(runSearch(ordinary, "L"));
    expect(await heavyOne).toBe("SEARCH_BUSY 503");
    const stopAfter = stoppedAt - waitedFrom;
    expect(await waiter).toBe("ok");
    const served = performance.now() - waitedFrom;
    console.log(`waiter past the grace: heavy stopped after ${stopAfter.toFixed(0)} ms, waiter served after ${served.toFixed(0)} ms`);
    // Stopped once the waiter had waited the grace (the re-check is armed from when it began to wait), not before and not much later.
    expect(stopAfter).toBeGreaterThanOrEqual(35);
    expect(stopAfter).toBeLessThan(40 + 60);
    // Served by the replacement executor (or M's executor), well before H's search would have ended.
    expect(served).toBeLessThan(1_000);
    expect(await lightLong).toBe("ok");
    expect(searchPoolStateForTests().cooldowns).toBe(0);
  }, 15_000);

  test("someone with ten 300 ms searches in a row (typing in ⌘K) is not heavy: with others waiting, never stopped, never cooled down", async () => {
    configureSearchPoolForTests({ workers: 2, deadlineMs: 10_000 });
    await searchPoolReadyForTests();
    const s300 = counting(calibrate(300));
    const results: string[] = [];
    for (let i = 0; i < 10; i++) results.push(await codeOf(runSearch(s300, "alice")));
    expect(searchPoolStateForTests().heavy).toEqual([]);
    const alice = codeOf(runSearch(s300, "alice"));
    await Bun.sleep(20);
    const bob = codeOf(runSearch(s300, "bob"));
    await Bun.sleep(20);
    const carol = codeOf(runSearch(ordinary, "carol"));
    results.push(...await Promise.all([alice, bob, carol]));
    results.push(await codeOf(runSearch(ordinary, "alice")));
    expect(results).toEqual(Array(14).fill("ok"));
    expect(searchPoolStateForTests().cooldowns).toBe(0);
  }, 30_000);

  test("heavy people together hold at most one executor of two: one is kept for the others", async () => {
    configureSearchPoolForTests({ ...SCALED, deadlineMs: 3_000 });
    await searchPoolReadyForTests();
    // Both become heavy with searches of 700 ms each (usually one).
    await Promise.all([makeHeavy("heavy-1", 700), makeHeavy("heavy-2", 700)]);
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
    await makeHeavy("heavy", 700);
    expect(searchPoolStateForTests().heavy).toEqual(["heavy"]);
    expect(await codeOf(runSearch(ordinary, "heavy"))).toBe("ok");
  }, 10_000);

  test("with one executor nothing is stopped early: a heavy person's long search finishes while someone sends trivial searches, which are served afterwards or refused busy after the queue wait", async () => {
    configureSearchPoolForTests({ ...SCALED, workers: 1, deadlineMs: 3_000, limits: { ...SCALED.limits, queueWaitMs: 300 } });
    await searchPoolReadyForTests();
    const sized = await makeHeavy("heavy", 700);
    expect(searchPoolStateForTests().heavy).toEqual(["heavy"]);
    const from = performance.now();
    let longEnded = 0;
    const long = codeOf(runSearch(sized(1_200), "heavy")).then((result) => { longEnded = performance.now() - from; return result; });
    await Bun.sleep(20);
    // At two executors this person's search would be stopped early after 100 ms for these.
    const trivial: Array<Promise<{ result: string; started: number; ended: number }>> = [];
    for (let i = 0; i < 8; i++) {
      const started = performance.now() - from;
      trivial.push(codeOf(runSearch(ordinary, "other")).then((result) => ({ result, started, ended: performance.now() - from })));
      await Bun.sleep(100);
    }
    expect(await long).toBe("ok");
    const answers = await Promise.all(trivial);
    for (const answer of answers) {
      expect(["ok", "SEARCH_BUSY 503"]).toContain(answer.result);
      if (answer.result === "ok") expect(answer.ended).toBeGreaterThanOrEqual(longEnded - 5);
      else expect(answer.ended - answer.started).toBeGreaterThanOrEqual(290);
    }
    expect(answers.some((answer) => answer.result === "SEARCH_BUSY 503")).toBe(true);
    expect(searchPoolStateForTests().cooldowns).toBe(0);
    expect(await codeOf(runSearch(ordinary, "other"))).toBe("ok");
  }, 20_000);

  // Guards against the withdrawn yield rule (a long search giving way to the next person's at one
  // executor): served in turn, two people sending long searches must both finish theirs.
  test("with one executor two people sending long searches in turn both make progress (no yielding to each other)", async () => {
    configureSearchPoolForTests({ ...SCALED, workers: 1 });
    await searchPoolReadyForTests();
    const long = counting(calibrate(400));
    const done: Record<string, Record<string, number>> = { a: {}, b: {} };
    const until = Date.now() + 4_000;
    await Promise.all(["a", "b"].map(async (owner) => {
      while (Date.now() < until) {
        const result = await codeOf(runSearch(long, owner));
        done[owner]![result] = (done[owner]![result] ?? 0) + 1;
      }
    }));
    console.log(`two long searchers at one executor: ${JSON.stringify(done)}`);
    // About ten 400 ms searches fit in 4 s, served in turn: each person finishes several.
    expect(done.a!.ok ?? 0).toBeGreaterThanOrEqual(3);
    expect(done.b!.ok ?? 0).toBeGreaterThanOrEqual(3);
    expect(searchPoolStateForTests().cooldowns).toBe(0);
  }, 20_000);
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

  test("a running search is answered at once when its signal aborts but runs on: its executor is kept, it holds its person's running search, its deadline is a strike", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 1_000, limits: { heavyMs: 60_000, cooldownMs: 2_000 } });
    await searchPoolReadyForTests();
    const [pid] = searchPoolStateForTests().pids;
    const controller = new AbortController();
    const running = codeOf(runSearch(HOSTILE, "a", { signal: controller.signal }));
    await Bun.sleep(50);
    const started = performance.now();
    controller.abort();
    expect(await running).toBe("SEARCH_BUSY 503");
    expect(performance.now() - started).toBeLessThan(50);
    // Not stopped: the same executor, still busy with it, and the person's next search waits behind it.
    expect(searchPoolStateForTests().pids).toEqual([pid!]);
    expect(searchPoolStateForTests().states).toEqual(["busy"]);
    expect(searchPoolStateForTests().running).toBe(1);
    const next = codeOf(runSearch(ordinary, "a"));
    await Bun.sleep(20);
    expect(searchPoolStateForTests().queued).toBe(1);
    // At its deadline it is stopped as any search: a strike, the cooldown, the waiting one refused.
    expect(await next).toBe("SEARCH_BUSY 429");
    const until = Date.now() + 2_000;
    while (alive(pid!) && Date.now() < until) await Bun.sleep(10);
    expect(alive(pid!)).toBe(false);
    expect(searchPoolStateForTests().cooldowns).toBe(1);
  });

  test("a running search that ends after its caller went away: its answer is discarded, its time counts, nothing is restarted", async () => {
    configureSearchPoolForTests({ workers: 1, deadlineMs: 5_000, limits: { heavyMs: 100 } });
    await searchPoolReadyForTests();
    const slow = counting(calibrate(300));
    const startedBefore = searchPoolStateForTests().started.length;
    const controller = new AbortController();
    const running = codeOf(runSearch(slow, "a", { signal: controller.signal }));
    await Bun.sleep(20);
    controller.abort();
    expect(await running).toBe("SEARCH_BUSY 503");
    const until = Date.now() + 3_000;
    while (searchPoolStateForTests().states[0] !== "ready" && Date.now() < until) await Bun.sleep(10);
    expect(searchPoolStateForTests().states).toEqual(["ready"]);
    expect(searchPoolStateForTests().heavy).toEqual(["a"]);
    expect(searchPoolStateForTests().started.length).toBe(startedBefore);
    expect(searchPoolStateForTests().cooldowns).toBe(0);
    expect(await codeOf(runSearch(ordinary, "a"))).toBe("ok");
  }, 15_000);

  test("two people aborting slow searches after 20 ms for 4 s: no executor is started; another person is always served, in about one search's time", async () => {
    // Default limits: each holds an executor about 4 s of the 4 s, under 5 s, so nobody is stopped early.
    configureSearchPoolForTests({ workers: 2, deadlineMs: 10_000 });
    await searchPoolReadyForTests();
    const slow = counting(calibrate(500));
    const startedBefore = searchPoolStateForTests().started.length;
    let stop = false;
    const attack = ["mallory-1", "mallory-2"].map(async (owner) => {
      let sent = 0;
      while (!stop) {
        const controller = new AbortController();
        const answer = codeOf(runSearch(slow, owner, { signal: controller.signal }));
        await Bun.sleep(20);
        controller.abort();
        await answer;
        sent += 1;
      }
      return sent;
    });
    const victim: Array<{ result: string; ms: number }> = [];
    const until = Date.now() + 4_000;
    while (Date.now() < until) {
      const started = performance.now();
      const result = await codeOf(runSearch(ordinary, "victim"));
      victim.push({ result, ms: performance.now() - started });
      await Bun.sleep(50);
    }
    stop = true;
    const sent = await Promise.all(attack);
    expect(Math.min(...sent)).toBeGreaterThan(20);
    expect(searchPoolStateForTests().started.length - startedBefore).toBe(0);
    expect(searchPoolStateForTests().pids.length).toBe(2);
    expect(victim.every((each) => each.result === "ok")).toBe(true);
    expect(Math.max(...victim.map((each) => each.ms))).toBeLessThan(1_500);
  }, 30_000);

  test("over HTTP: a client that closes its request hears nothing more; its search runs on in the same executor", async () => {
    const { serveRequest } = await import("../server/longRequests");
    configureSearchPoolForTests({ workers: 1, deadlineMs: 1_000, limits: { heavyMs: 60_000 } });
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
      const until = Date.now() + 500;
      while (settled === "" && Date.now() < until) await Bun.sleep(10);
      expect(settled).toBe("SEARCH_BUSY 503");
      expect(alive(pid!)).toBe(true);
      expect(searchPoolStateForTests().states).toEqual(["busy"]);
    } finally {
      server.stop(true);
    }
  });
});
