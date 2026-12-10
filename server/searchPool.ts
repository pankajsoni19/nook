import type { Subprocess } from "bun";
import { fileURLToPath } from "node:url";
import { config } from "./config";
import { db } from "./db";
import { logger, shortId, withLogContext } from "./log";
import { allowRequestIdle, currentRequestSignal } from "./longRequests";
import { runSearchTask, type SearchTask, type SearchTaskResult } from "./searchTask";

const slog = logger("search");

/**
 * Where full-text searches run (T860; amendment 2026-12-10 to D1726). A search is planned on the
 * server (each search's own builder: its SQL, its access predicate, its parameters) and run by one of
 * `SEARCH_WORKERS` executor processes (server/searchExecutor.ts), each with its own read-only
 * connection. A search that passes `SEARCH_DEADLINE_MS` is stopped by killing its executor (SIGKILL:
 * bun:sqlite cannot interrupt a statement, and a worker thread's `terminate()` waits for it) and a
 * new one is started; the caller gets `SEARCH_TOO_SLOW`. The server's event loop never runs a
 * search's SQL, so one search no longer holds every other request.
 *
 * - **Inline**, on the server's own connection with no deadline (the same task, the same code):
 *   `SEARCH_WORKERS=0`, a search called inside a transaction (it must see that transaction's writes),
 *   an in-memory database, and while executors cannot be started (below).
 * - **Read-your-writes.** An executor's connection reads the database file in WAL mode: it sees
 *   every commit made before the search was dispatched.
 * - **Saturation.** Per person, one search runs and at most `perPerson` more wait; at most
 *   `queuedTotal` wait in all; a waiting search is dropped after 3 s (the deadline when shorter;
 *   `queueWaitMs` when set), so a refused search hears so quickly; people take turns
 *   (the one served longest ago goes first). After a `SEARCH_TOO_SLOW` that person's waiting
 *   searches are dropped and new ones refused for `cooldownMs`, three times that after a second one
 *   and nine times after a third (20 s, 60 s, 180 s), counted again from one after `strikeResetMs`
 *   (10 minutes) with none. Refusals are `SEARCH_BUSY` (429 for the person's own limit or cooldown,
 *   with Retry-After the cooldown's remaining seconds; 503 for a full or slow pool, `retryAfterS`).
 * - **Fairness** (T861): depends only on load and on the person's own history. A person who used
 *   more than `heavyMs` (5 s) of executor time in the last `budgetWindowMs` (a minute; a search
 *   still running counts) is *heavy*. Searches that are not heavy go first, and heavy people
 *   together may hold at most `SEARCH_WORKERS - 1` executors (at least one), so with two or more
 *   one is kept for the others. When a search that is not heavy waits with no executor free or
 *   starting for at least `preemptGraceMs` (400 ms; an executor that frees on its own serves it
 *   first, D1751), a heavy person's search that has itself run at least `preemptAfterMs` (1 s) is
 *   stopped early (the one that started last): `SEARCH_BUSY` (503, Retry-After `retryAfterS`), not
 *   too slow: no strike, no cooldown, and that person's waiting searches stay in line. Only a
 *   deadline or an executor's death is a strike. With `SEARCH_WORKERS=1` nothing is kept back and
 *   nothing is stopped early: searches are served in turn, each to its end or deadline.
 * - **Gone callers.** A search whose request was aborted (or whose agent run was stopped) is
 *   dropped while it waits. While it runs it is answered at once but runs on to its end or deadline
 *   (its result discarded): it keeps its person's running search, its time counts, and its deadline
 *   is a strike as for any search. An abort never stops an executor.
 * - **An executor that dies during a search** (a crash, out of memory) counts as that search being
 *   too slow: `SEARCH_TOO_SLOW`, the person's cooldown, their waiting searches dropped. After
 *   `busyDeaths` such deaths in a row (no search answered in between) the next executor starts only
 *   after `respawnBackoffMs`, doubling each time up to `respawnBackoffMaxMs`.
 * - **Start failures.** An executor not ready within `readyMs` (or that exits first) is a start
 *   failure; after three in a row the error is logged (once per try), searches run inline,
 *   `searchPoolHealth()` says so (not on the public `GET /api/health`), and starting is tried again
 *   every `retryMs`.
 * - **HTTP.** A request that waits for the pool may stay silent for the queue wait plus the deadline:
 *   its idle limit is raised to that plus `idleMarginMs` (server/longRequests.ts), so Bun never closes
 *   it before it hears its answer, `SEARCH_BUSY` and `SEARCH_TOO_SLOW` included.
 * - **Logs** never hold a query or its words: counts and codes only.
 */
export const SEARCH_POOL_LIMITS = Object.freeze({ queueWaitMs: 0, idleMarginMs: 5_000, perPerson: 4, queuedTotal: 32, cooldownMs: 20_000, readyMs: 5_000, startFailures: 3, retryMs: 60_000, retryAfterS: 2, heavyMs: 5_000, budgetWindowMs: 60_000, preemptAfterMs: 1_000, preemptGraceMs: 400, strikeResetMs: 600_000, busyDeaths: 3, respawnBackoffMs: 1_000, respawnBackoffMaxMs: 30_000 });

const QUEUE_WAIT_MS = 3_000;

export const SEARCH_TOO_SLOW_MESSAGE = "This search took too long and was stopped. Try more specific words.";
export const SEARCH_BUSY_MESSAGE = "Too many searches are running. Try again in a moment.";
export const SEARCH_OWN_LIMIT_MESSAGE = "Your earlier searches are still running. Try again in a few seconds.";
/** The person's own pause after a search of theirs passed the deadline, with the seconds left (rounded up). */
export const searchCooldownMessage = (seconds: number) =>
  `Your last search took too long, so search is paused for you for about ${seconds} ${seconds === 1 ? "second" : "seconds"}. Try more specific words.`;

/**
 * Why a search was not run (`SEARCH_BUSY` only): `cooldown` (this person's pause after a search of
 * theirs passed the deadline; 429), `own_limit` (this person already has a search running and four
 * waiting; 429), `server_busy` (the server's queue or executors; 503).
 */
export type SearchBusyReason = "cooldown" | "own_limit" | "server_busy";

/** A search that was stopped at its deadline (`SEARCH_TOO_SLOW`), or not run (`SEARCH_BUSY`, with its `reason`). */
export class SearchPoolError extends Error {
  constructor(readonly code: "SEARCH_TOO_SLOW" | "SEARCH_BUSY", readonly status: 429 | 503, message: string, readonly retryAfterSeconds?: number, readonly reason?: SearchBusyReason) {
    super(message);
    this.name = "SearchPoolError";
  }
}
/**
 * An HTTP answer for a stopped or refused search: `{ error, code }` (and `reason` for `SEARCH_BUSY`)
 * with its status, and Retry-After for `SEARCH_BUSY` only. Never rows, never how long it ran.
 */
export function searchPoolErrorResponse(error: SearchPoolError) {
  return {
    status: error.status,
    body: error.reason === undefined ? { error: error.message, code: error.code } : { error: error.message, code: error.code, reason: error.reason },
    headers: error.retryAfterSeconds === undefined ? {} as Record<string, string> : { "Retry-After": String(error.retryAfterSeconds) }
  };
}
const tooSlow = () => new SearchPoolError("SEARCH_TOO_SLOW", 503, SEARCH_TOO_SLOW_MESSAGE);
/** The server's queue or executors are full (503), or this person's own waiting limit (429). */
const busy = (status: 429 | 503) => status === 429
  ? new SearchPoolError("SEARCH_BUSY", 429, SEARCH_OWN_LIMIT_MESSAGE, limits.retryAfterS, "own_limit")
  : new SearchPoolError("SEARCH_BUSY", 503, SEARCH_BUSY_MESSAGE, limits.retryAfterS, "server_busy");
/** This person's pause after a too-slow search, `leftMs` still to go. */
const coolingDown = (leftMs: number) => {
  const seconds = Math.max(1, Math.ceil(leftMs / 1000));
  return new SearchPoolError("SEARCH_BUSY", 429, searchCooldownMessage(seconds), seconds, "cooldown");
};

const settings = { workers: config.search.workers, deadlineMs: config.search.deadlineMs, forceInline: false };
/** The clock for cooldowns, strikes and executor time (tests move it). */
let now = () => Date.now();
const limits: { -readonly [K in keyof typeof SEARCH_POOL_LIMITS]: number } = { ...SEARCH_POOL_LIMITS };

type Job = {
  id: number; owner: string; task: SearchTask;
  resolve: (value: SearchTaskResult) => void; reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  /** When it was sent to an executor (`now()`), while it runs. */
  startedAt: number | null;
  /** When it started waiting (`now()`). */
  enqueuedAt: number;
};
type Slot = {
  proc: Subprocess; state: "starting" | "ready" | "busy";
  job: Job | null; readyTimer: ReturnType<typeof setTimeout> | null;
  probes: Map<number, (value: unknown) => void>;
};

const executorPath = fileURLToPath(new URL("./searchExecutor.ts", import.meta.url));
let slots: Slot[] = [];
/** Waiting searches per person, in the order the people first waited. */
const queues = new Map<string, Job[]>();
let queued = 0;
const running = new Map<string, number>();
/** When each person was last served (a sequence number): the one served longest ago goes next. */
const served = new Map<string, number>();
let serveSeq = 0;
const cooldowns = new Map<string, number>();
/** Searches stopped as too slow per person (for the escalating cooldown) and when the last was. */
const strikes = new Map<string, { count: number; at: number }>();
/** Executor time each person used, as [start, end] spans within the last `budgetWindowMs`. */
const usage = new Map<string, Array<[number, number]>>();
let preemptTimer: ReturnType<typeof setTimeout> | null = null;
let nextId = 0;
let startFailures = 0;
let degraded = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** Executors that died during a search with no search answered since, and when the next may start. */
let busyDeaths = 0;
let respawnAt = 0;
let respawnTimer: ReturnType<typeof setTimeout> | null = null;
/** The last thousand executors started, by pid (tests: none may outlive the pool). */
const started: number[] = [];
/** Tests only: sees every task the pool is given. */
let taskObserver: ((task: SearchTask, owner: string) => void) | null = null;
/** Tests only: another executor script (one that exits or starts slowly). */
let executorOverride: string | null = null;

/** How long a search may wait for an executor: 3 s, the deadline when shorter, `queueWaitMs` when set. */
const queueWaitMs = () => limits.queueWaitMs || Math.min(QUEUE_WAIT_MS, settings.deadlineMs);

const inMemory = () => db.filename === "" || db.filename === ":memory:";
const inlineNow = () => settings.workers === 0 || settings.forceInline || degraded || db.inTransaction || inMemory();

/** How searches run: `degraded` while executors cannot be started (searches then run inline). */
export const searchPoolHealth = () => ({ workers: settings.workers, degraded });

/** Sends `message` to the executor; false when it cannot be sent (it died: ERR_IPC_CHANNEL_CLOSED). */
function send(slot: Slot, message: unknown) {
  try {
    slot.proc.send(message);
    return true;
  } catch {
    return false;
  }
}

function removeSlot(slot: Slot) {
  slots = slots.filter((each) => each !== slot);
  if (slot.readyTimer) { clearTimeout(slot.readyTimer); slot.readyTimer = null; }
}

function kill(slot: Slot) {
  removeSlot(slot);
  try { slot.proc.kill("SIGKILL"); } catch { /* already gone */ }
}

function startFailed(slot: Slot) {
  kill(slot);
  startFailures += 1;
  if (startFailures < limits.startFailures) { fill(); return; }
  // Once per try (the retry below logs it again if it fails again), with no request's context.
  if (!degraded) withLogContext({}, () => slog.error(`Search executors could not be started (${startFailures} tries in a row): searches run on the server's own connection, with no deadline, until one starts. Trying again every ${Math.round(limits.retryMs / 1000)} s.`));
  degraded = true;
  for (const each of slots.filter((one) => one.state === "starting")) kill(each);
  drainInline();
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    // One more failure degrades again at once; a start recovers.
    startFailures = limits.startFailures - 1;
    degraded = false;
    fill();
  }, limits.retryMs);
  retryTimer.unref?.();
}

type Outbound = { kind: string; ok?: boolean; id?: number; value?: unknown; error?: string; name?: string; code?: string; errno?: number };

function onMessage(slot: Slot, message: Outbound) {
  if (message.kind === "ready") {
    // It may have died since it said so (the channel is closed): a start failure.
    if (!send(slot, { kind: "open", path: db.filename })) startFailed(slot);
    return;
  }
  if (message.kind === "opened") {
    if (!message.ok) { startFailed(slot); return; }
    if (slot.readyTimer) { clearTimeout(slot.readyTimer); slot.readyTimer = null; }
    if (degraded) { kill(slot); return; }
    if (startFailures > 0) slog.info("Search executors started again");
    startFailures = 0;
    slot.state = "ready";
    pump();
    return;
  }
  if (message.kind !== "reply") return;
  const probe = slot.probes.get(message.id!);
  if (probe) { slot.probes.delete(message.id!); probe(message.value); return; }
  const job = slot.job;
  if (!job || job.id !== message.id) return;
  if (job.timer) clearTimeout(job.timer);
  slot.job = null;
  slot.state = "ready";
  busyDeaths = 0;
  respawnAt = 0;
  finished(job);
  if (message.ok) job.resolve(message.value as SearchTaskResult);
  else {
    // As the executor threw it: its name and SQLite's code and errno (an SQLiteError's).
    const error = Object.assign(new Error(message.error ?? "Search failed"), message.code === undefined ? {} : { code: message.code }, message.errno === undefined ? {} : { errno: message.errno });
    error.name = message.name ?? "Error";
    job.reject(error);
  }
  pump();
}

function spawn() {
  const holder: { slot: Slot | null } = { slot: null };
  // No secret, no setting: the executor reads only what the server sends it. `env: {}` alone is not
  // enough: Bun loads .env, .env.local, .env.development… from the working directory into the child,
  // so `--no-env-file`; and `--config=/dev/null` so a bunfig.toml there (its preload) is not read.
  const proc = Bun.spawn([process.execPath, "--no-env-file", "--config=/dev/null", executorOverride ?? executorPath], {
    ipc: (message: Outbound) => { if (holder.slot && slots.includes(holder.slot)) onMessage(holder.slot, message); },
    env: {},
    stdio: ["ignore", "ignore", "inherit"]
  });
  const slot: Slot = { proc, state: "starting", job: null, readyTimer: null, probes: new Map() };
  holder.slot = slot;
  started.push(proc.pid);
  if (started.length > 1000) started.splice(0, started.length - 1000);
  // The server's own lifetime decides when it exits, never a search executor.
  proc.unref();
  slot.readyTimer = setTimeout(() => { slot.readyTimer = null; if (slots.includes(slot)) startFailed(slot); }, limits.readyMs);
  slot.readyTimer.unref?.();
  slots.push(slot);
  void proc.exited.then(() => {
    if (!slots.includes(slot)) return;
    // It died on its own: before it was ready, a start failure; else its search fails and it is replaced.
    if (slot.state === "starting") { startFailed(slot); return; }
    removeSlot(slot);
    const job = slot.job;
    if (job) {
      // It died during a search (a crash, out of memory): like a search past its deadline, and its
      // next start waits when it keeps happening.
      busyDeaths += 1;
      if (busyDeaths >= limits.busyDeaths) respawnAt = Date.now() + Math.min(limits.respawnBackoffMaxMs, limits.respawnBackoffMs * 2 ** (busyDeaths - limits.busyDeaths));
      stopped(job, "A search executor stopped during a search");
      return;
    }
    fill();
    pump();
  });
}

/** Starts executors up to `SEARCH_WORKERS` (lazily: the first search starts them). */
function fill() {
  if (degraded || settings.workers === 0) return;
  const wait = respawnAt - Date.now();
  if (wait > 0) {
    if (!respawnTimer) {
      respawnTimer = setTimeout(() => { respawnTimer = null; fill(); pump(); }, wait);
      respawnTimer.unref?.();
    }
    return;
  }
  while (slots.length < settings.workers) spawn();
}

/**
 * `job` ended without an answer (its deadline passed, or its executor died): SEARCH_TOO_SLOW, the
 * person's cooldown, their waiting searches refused; then the pool fills and goes on.
 */
function stopped(job: Job, message: string) {
  if (job.timer) { clearTimeout(job.timer); job.timer = null; }
  finished(job);
  const at = now();
  const last = strikes.get(job.owner);
  const count = last && at - last.at < limits.strikeResetMs ? last.count + 1 : 1;
  strikes.set(job.owner, { count, at });
  if (strikes.size > 1000) for (const [owner, each] of strikes) if (at - each.at >= limits.strikeResetMs) strikes.delete(owner);
  const pauseMs = limits.cooldownMs * 3 ** (Math.min(count, 3) - 1);
  cooldowns.set(job.owner, at + pauseMs);
  for (const waiting of [...(queues.get(job.owner) ?? [])]) {
    dequeue(waiting);
    if (waiting.timer) clearTimeout(waiting.timer);
    waiting.reject(coolingDown(pauseMs));
  }
  // Under the search's own person, never the request that happened to start the timer; never the query.
  withLogContext({ user: shortId(job.owner) }, () => slog.warn(message, { deadlineMs: settings.deadlineMs }));
  job.reject(tooSlow());
  fill();
  pump();
}

/**
 * `job` (a heavy person's) was stopped early for a waiting search: `SEARCH_BUSY` 503, try again
 * shortly. Its time counts; no strike, no cooldown, the person's waiting searches stay in line.
 */
function preempted(job: Job) {
  if (job.timer) { clearTimeout(job.timer); job.timer = null; }
  finished(job);
  withLogContext({ user: shortId(job.owner) }, () => slog.info("A heavy search was stopped early for a waiting one"));
  job.reject(busy(503));
  fill();
  pump();
}

/** `job` no longer runs: its person's running count, and the executor time it used. */
function finished(job: Job) {
  const owner = job.owner;
  const count = (running.get(owner) ?? 1) - 1;
  if (count <= 0) running.delete(owner);
  else running.set(owner, count);
  if (job.startedAt === null) return;
  const at = now();
  const from = at - limits.budgetWindowMs;
  const spans = (usage.get(owner) ?? []).filter(([, end]) => end > from);
  spans.push([job.startedAt, at]);
  usage.set(owner, spans);
  job.startedAt = null;
  if (usage.size > 1000) for (const [each, list] of usage) if (list.every(([, end]) => end <= from) && !running.has(each)) usage.delete(each);
}

/** Executor time `owner` used in the last `budgetWindowMs`, a search still running included. */
function usedMs(owner: string, at: number) {
  const from = at - limits.budgetWindowMs;
  let total = 0;
  for (const [start, end] of usage.get(owner) ?? []) if (end > from) total += end - Math.max(start, from);
  for (const slot of slots) if (slot.job?.owner === owner && slot.job.startedAt !== null) total += at - Math.max(slot.job.startedAt, from);
  return total;
}
const heavy = (owner: string, at: number) => usedMs(owner, at) > limits.heavyMs;

function dequeue(job: Job) {
  const queue = queues.get(job.owner);
  const at = queue?.indexOf(job) ?? -1;
  if (!queue || at < 0) return false;
  queue.splice(at, 1);
  queued -= 1;
  if (queue.length === 0) queues.delete(job.owner);
  return true;
}

/**
 * The next waiting search: of the people with none running, those who are not heavy first, then the
 * one served longest ago; a heavy person only while heavy people hold fewer than `SEARCH_WORKERS - 1`
 * executors (at least one).
 */
function nextJob() {
  const at = now();
  const heavyRunning = slots.filter((slot) => slot.job && heavy(slot.job.owner, at)).length;
  const heavyRoom = heavyRunning < Math.max(1, settings.workers - 1);
  let best: string | null = null;
  let bestHeavy = true;
  for (const owner of queues.keys()) {
    if ((running.get(owner) ?? 0) >= 1) continue;
    const isHeavy = heavy(owner, at);
    if (isHeavy && !heavyRoom) continue;
    if (best === null || (bestHeavy && !isHeavy) || (bestHeavy === isHeavy && (served.get(owner) ?? 0) < (served.get(best) ?? 0))) {
      best = owner;
      bestHeavy = isHeavy;
    }
  }
  if (best === null) return null;
  const job = queues.get(best)![0]!;
  dequeue(job);
  served.set(best, ++serveSeq);
  if (served.size > 1000) for (const owner of served.keys()) if (!queues.has(owner) && !running.has(owner)) served.delete(owner);
  return job;
}

function pump() {
  if (degraded) { drainInline(); return; }
  for (const slot of slots) {
    if (slot.state !== "ready") continue;
    const job = nextJob();
    if (!job) break;
    dispatch(slot, job);
  }
  preempt();
}

/**
 * A search that is not heavy has waited at least `preemptGraceMs` and no executor is free or starting:
 * of the running searches whose person is heavy and that have run `preemptAfterMs` themselves, the one
 * that started last is stopped early (`preempted`). When none qualifies yet, this looks again when the
 * first one would (the grace counted from when the waiter began to wait, D1751). Never with one executor.
 */
function preempt() {
  if (preemptTimer) { clearTimeout(preemptTimer); preemptTimer = null; }
  // With one executor there is no reserve, and an early stop would let one person's trivial searches
  // keep another's long search from ever finishing: searches are served in turn instead.
  if (degraded || queued === 0 || settings.workers < 2) return;
  const at = now();
  // D1751: the longest-waiting search that is not heavy (the head of its person's line), by when it began to wait.
  let lightSince = Number.POSITIVE_INFINITY;
  for (const [owner, queue] of queues) if ((running.get(owner) ?? 0) === 0 && !heavy(owner, at)) lightSince = Math.min(lightSince, queue[0]!.enqueuedAt);
  if (!Number.isFinite(lightSince) || slots.some((slot) => slot.state !== "busy") || slots.length < settings.workers) return;
  // A waiter that an executor freeing on its own serves within the grace costs nobody a stop.
  const graceLeft = Math.max(0, lightSince + limits.preemptGraceMs - at);
  let last: Slot | null = null;
  let soonest = Number.POSITIVE_INFINITY;
  for (const slot of slots) {
    const job = slot.job;
    if (!job || job.startedAt === null) continue;
    // Until its person is heavy (its own run counts), until it has run long enough itself, and until the waiter has waited the grace.
    const left = Math.max(limits.heavyMs - usedMs(job.owner, at) + 1, job.startedAt + limits.preemptAfterMs - at, graceLeft, 0);
    if (left === 0) { if (!last || job.startedAt >= last.job!.startedAt!) last = slot; }
    else soonest = Math.min(soonest, left);
  }
  if (last) {
    const job = last.job!;
    kill(last);
    preempted(job);
    return;
  }
  if (Number.isFinite(soonest)) {
    preemptTimer = setTimeout(() => { preemptTimer = null; preempt(); }, Math.max(1, soonest));
    preemptTimer.unref?.();
  }
}

function dispatch(slot: Slot, job: Job) {
  if (job.timer) clearTimeout(job.timer);
  slot.state = "busy";
  slot.job = job;
  job.startedAt = now();
  running.set(job.owner, (running.get(job.owner) ?? 0) + 1);
  // The deadline starts here; a waiting search had its own in the queue.
  job.timer = setTimeout(() => {
    job.timer = null;
    if (slot.job !== job) return;
    kill(slot);
    stopped(job, "A search passed its deadline and was stopped");
  }, settings.deadlineMs);
  if (send(slot, { kind: "run", id: job.id, task: job.task, deadlineMs: settings.deadlineMs })) return;
  // The executor died before it got the search: the search goes back to the head of its person's
  // line (with a new wait), the executor is replaced, and the next ready one may take it.
  clearTimeout(job.timer);
  job.timer = null;
  slot.job = null;
  job.startedAt = null;
  finished(job);
  kill(slot);
  requeue(job);
  fill();
}

/** Puts `job` back first in its person's line, waiting again (at most `queueWaitMs`). */
function requeue(job: Job) {
  const queue = queues.get(job.owner);
  if (queue) queue.unshift(job);
  else queues.set(job.owner, [job]);
  queued += 1;
  job.timer = setTimeout(() => { job.timer = null; if (dequeue(job)) job.reject(busy(503)); }, queueWaitMs());
}

/** While executors cannot start, waiting searches run inline (with no deadline), in turn. */
function drainInline() {
  for (let job = nextJob(); job; job = nextJob()) {
    if (job.timer) clearTimeout(job.timer);
    try { job.resolve(runSearchTask(db, job.task)); } catch (error) { job.reject(error as Error); }
  }
}

/**
 * Runs `task` for `owner` (the person searching, whose turn, limits and executor time it counts
 * against): in an executor with the deadline, or inline (see above). Rejects with `SearchPoolError`
 * when the search was stopped or refused; other errors are the search's own. `signal` (by default the
 * signal of the request being served) drops a waiting search when it aborts (a running one is answered and runs on: `abandon`).
 */
export function runSearch(task: SearchTask, owner: string, options: { signal?: AbortSignal | null } = {}): Promise<SearchTaskResult> {
  taskObserver?.(task, owner);
  if (inlineNow()) {
    try { return Promise.resolve(runSearchTask(db, task)); } catch (error) { return Promise.reject(error); }
  }
  const signal = options.signal === undefined ? currentRequestSignal() : options.signal;
  if (signal?.aborted) return Promise.reject(busy(503));
  const until = cooldowns.get(owner);
  if (until !== undefined) {
    const left = until - now();
    if (left > 0) return Promise.reject(coolingDown(left));
    cooldowns.delete(owner);
  }
  if ((queues.get(owner)?.length ?? 0) >= limits.perPerson) return Promise.reject(busy(429));
  if (queued >= limits.queuedTotal) return Promise.reject(busy(503));
  // The longest this search can take to answer: the request that waits for it stays open that long.
  allowRequestIdle(queueWaitMs() + settings.deadlineMs + limits.idleMarginMs);
  fill();
  return new Promise<SearchTaskResult>((resolve, reject) => {
    const onAbort = () => abandon(job);
    const settle = () => signal?.removeEventListener("abort", onAbort);
    const job: Job = {
      id: ++nextId, owner, task, timer: null, startedAt: null, enqueuedAt: now(),
      resolve: (value) => { settle(); resolve(value); },
      reject: (error) => { settle(); reject(error); }
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const queue = queues.get(owner);
    if (queue) queue.push(job);
    else queues.set(owner, [job]);
    queued += 1;
    job.timer = setTimeout(() => { job.timer = null; if (dequeue(job)) { job.reject(busy(503)); preempt(); } }, queueWaitMs());
    pump();
  });
}

/**
 * The caller went away: a waiting search is dropped; a running one is answered `SEARCH_BUSY` at once
 * but not stopped: it runs on to its end or its deadline (its result discarded), still holds its
 * person's running search and counts against them, and a deadline is a strike as for any search.
 * Stopping it would cost an executor start each time, which anyone can repeat at will.
 */
function abandon(job: Job) {
  if (dequeue(job)) {
    if (job.timer) { clearTimeout(job.timer); job.timer = null; }
    job.reject(busy(503));
    pump();
    return;
  }
  if (slots.some((each) => each.job === job)) job.reject(busy(503));
}

/**
 * Stops every executor and fails every search in flight or waiting (shutdown, tests). The next search
 * starts executors again (even when they could not start before: its retry is cleared too).
 */
export function stopSearchPool() {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  degraded = false;
  startFailures = 0;
  if (respawnTimer) { clearTimeout(respawnTimer); respawnTimer = null; }
  if (preemptTimer) { clearTimeout(preemptTimer); preemptTimer = null; }
  busyDeaths = 0;
  respawnAt = 0;
  for (const slot of [...slots]) {
    const job = slot.job;
    kill(slot);
    if (job) {
      if (job.timer) clearTimeout(job.timer);
      finished(job);
      job.reject(new Error("Search stopped"));
    }
  }
  for (const jobs of [...queues.values()]) {
    for (const job of [...jobs]) {
      dequeue(job);
      if (job.timer) clearTimeout(job.timer);
      job.reject(new Error("Search stopped"));
    }
  }
}

// ---------------------------------------------------------------- tests

type TestSettings = { workers?: number; deadlineMs?: number; forceInline?: boolean; limits?: Partial<typeof SEARCH_POOL_LIMITS> };

/** Test hook: the pool's settings (stops the pool first; a value left out is kept). */
export function configureSearchPoolForTests(next: TestSettings) {
  stopSearchPool();
  settings.workers = next.workers ?? settings.workers;
  settings.deadlineMs = next.deadlineMs ?? settings.deadlineMs;
  settings.forceInline = next.forceInline ?? settings.forceInline;
  Object.assign(limits, next.limits ?? {});
  cooldowns.clear();
  strikes.clear();
  usage.clear();
  running.clear();
  served.clear();
  startFailures = 0;
  degraded = false;
}

/** Test hook: the settings now, for a test to put back (`limits` back to the defaults). */
export const searchPoolSettingsForTests = (): TestSettings => ({ ...settings, limits: { ...SEARCH_POOL_LIMITS } });

/** Test hook: the clock for cooldowns, strikes and executor time; null for the real one. */
export function setSearchPoolClockForTests(clock: (() => number) | null) {
  now = clock ?? (() => Date.now());
}

/** Test hook: a function that sees every task the pool is given; null for none. */
export function observeSearchTasksForTests(observer: ((task: SearchTask, owner: string) => void) | null) {
  taskObserver = observer;
}

/** Test hook: start a different executor script; null for the real one. */
export function setSearchExecutorForTests(path: string | null) {
  stopSearchPool();
  executorOverride = path;
}

/** Test hook: the live executors, every one started so far, the waiting and running searches. */
export const searchPoolStateForTests = () => ({
  pids: slots.map((slot) => slot.proc.pid), states: slots.map((slot) => slot.state), started: [...started], queued, degraded,
  running: [...running.values()].reduce((sum, count) => sum + count, 0), cooldowns: cooldowns.size,
  heavy: [...new Set([...usage.keys(), ...slots.flatMap((slot) => slot.job ? [slot.job.owner] : [])])].filter((owner) => heavy(owner, now())).sort()
});

/** Test hook: each idle executor's CPU time and the rows left in its private tables. */
export async function probeSearchExecutorsForTests() {
  const answers = slots.filter((slot) => slot.state === "ready").map((slot) => new Promise<{ cpuMs: number; snippetRows: number; envKeys: string[] }>((resolve) => {
    const id = ++nextId;
    slot.probes.set(id, (value) => resolve(value as { cpuMs: number; snippetRows: number; envKeys: string[] }));
    if (!send(slot, { kind: "probe", id })) resolve({ cpuMs: -1, snippetRows: -1, envKeys: [] });
  }));
  return Promise.all(answers);
}

/** Test hook: resolves once `SEARCH_WORKERS` executors are ready. */
export async function searchPoolReadyForTests(timeoutMs = 10_000) {
  fill();
  const until = Date.now() + timeoutMs;
  while (degraded || slots.filter((slot) => slot.state === "ready").length < settings.workers) {
    if (Date.now() > until) throw new Error("search executors did not start");
    await Bun.sleep(5);
  }
}
