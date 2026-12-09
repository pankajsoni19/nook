/**
 * A search executor's watchdog (server/searchExecutor.ts; T860): a worker thread inside the executor
 * that runs while the executor's own thread is inside a statement (bun:sqlite cannot interrupt one,
 * so that thread hears nothing until the statement ends). Every 500 ms it kills its process
 * (SIGKILL to its own pid) when
 * - the server is gone (the parent process id changed: the executor was re-parented), or
 * - the search running now passed its deadline by 2 s (the server stops it at the deadline; this is
 *   for when the server could not).
 * It imports nothing. The executor shares `[started, deadlineMs]` with it (`started` on a monotonic
 * clock: the thread's time origin plus performance.now(), the same in both threads; 0 when no search
 * runs). The executor exits if this thread errs or ends.
 */
type Start = { shared: SharedArrayBuffer; ppid: number; pid: number };
const scope = globalThis as unknown as { onmessage: ((event: MessageEvent<Start>) => void) | null };

const CHECK_MS = 500;
const GRACE_MS = 2_000;

scope.onmessage = (event) => {
  const { shared, ppid, pid } = event.data;
  const running = new Float64Array(shared);
  setInterval(() => {
    const started = running[0]!;
    const deadlineMs = running[1]!;
    const late = started > 0 && deadlineMs > 0 && performance.timeOrigin + performance.now() - started > deadlineMs + GRACE_MS;
    if (process.ppid !== ppid || late) process.kill(pid, "SIGKILL");
  }, CHECK_MS);
};

export {};
