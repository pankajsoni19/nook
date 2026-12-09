import { Database } from "bun:sqlite";
import { snippetIndexRowsForTests } from "./searchSnippets";
import { refusedSearchSql, runSearchTask, type SearchTask } from "./searchTask";

/**
 * A search executor: a child process of the server that runs full-text searches the server planned
 * (server/searchPool.ts, T860). It is spawned with an empty environment and imports only bun:sqlite
 * and the pure search helpers (server/searchTask.ts), never the server's database, configuration or
 * start-up code: it holds no secret, and the only file it opens is the database, read-only.
 *
 * Messages from the server, one at a time:
 * - `{ open, path }`: opens `path` read-only (`query_only`, a 1 s busy timeout); replies `{ opened }`.
 * - `{ run, task, deadlineMs }`: runs the task in one read transaction (its ranked rows and their
 *   previews see one snapshot); replies `{ id, ok, value }` or `{ id, ok: false, error, name, code,
 *   errno }` (SQLite's error code kept). A task whose SQL is not one SELECT (or WITH) statement, or
 *   that names PRAGMA, VACUUM, ATTACH or DETACH, is refused (the server only sends its own SQL: this
 *   is defence in depth).
 * - `{ probe }`: tests only: this process's CPU time, the rows left in its private tables, its environment's names.
 *
 * The server kills it (SIGKILL) when a search passes its deadline: bun:sqlite has no interrupt, so
 * that is the only way to stop a running statement. When the server goes away, it exits; while a
 * statement runs it cannot hear that, so a watchdog thread (server/searchWatchdog.ts) kills it when
 * the server is gone or the search is 2 s past its deadline. If that thread errs or ends, the
 * executor exits.
 */
type Inbound =
  | { kind: "open"; path: string }
  | { kind: "run"; id: number; task: SearchTask; deadlineMs?: number }
  | { kind: "probe"; id: number };

let conn: Database | null = null;
const send = (message: unknown) => { process.send?.(message); };

// The watchdog: `[started, deadlineMs]` of the search running now, shared with its thread. `started`
// is on a monotonic clock both threads read alike (each thread's time origin plus its own
// performance.now()), so a change of the wall clock neither stops a search early nor lets it run on.
const running = new Float64Array(new SharedArrayBuffer(16));
const monotonicMs = () => performance.timeOrigin + performance.now();
const watchdog = new Worker(new URL("./searchWatchdog.ts", import.meta.url));
watchdog.postMessage({ shared: running.buffer, ppid: process.ppid, pid: process.pid });
// It never keeps the executor alive by itself; without it, nothing would stop a statement when the
// server is gone, so the executor exits with it (the pool starts another).
(watchdog as unknown as { unref?: () => void }).unref?.();
watchdog.addEventListener("error", () => process.exit(1));
watchdog.addEventListener("close", () => process.exit(1));
/** Tests only: the watchdog thread. */
export const watchdogForTests = watchdog;

// The listener first: a message sent before it exists is lost, so the server waits for `ready`.
process.on("message", (message: Inbound) => {
  if (message.kind === "open") {
    try {
      conn = new Database(message.path, { readonly: true, strict: true });
      conn.exec("PRAGMA query_only = ON");
      conn.exec("PRAGMA busy_timeout = 1000");
      send({ kind: "opened", ok: true });
    } catch (error) {
      send({ kind: "opened", ok: false, error: error instanceof Error ? error.message : String(error) });
    }
    return;
  }
  if (message.kind === "probe") {
    const cpu = process.cpuUsage();
    send({ kind: "reply", id: message.id, ok: true, value: { cpuMs: (cpu.user + cpu.system) / 1000, snippetRows: snippetIndexRowsForTests(), envKeys: Object.keys(process.env) } });
    return;
  }
  if (message.kind === "run") {
    try {
      if (!conn) throw new Error("The search executor has no database open");
      const refused = refusedSearchSql(message.task.sql);
      if (refused) throw Object.assign(new Error(refused), { name: "SearchTaskRefused" });
      const reader = conn;
      running[1] = message.deadlineMs ?? 0;
      running[0] = monotonicMs();
      const value = reader.transaction(() => runSearchTask(reader, message.task))();
      running[0] = 0;
      send({ kind: "reply", id: message.id, ok: true, value });
    } catch (error) {
      running[0] = 0;
      const { code, errno } = error as { code?: unknown; errno?: unknown };
      send({
        kind: "reply", id: message.id, ok: false,
        error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : "Error",
        ...(typeof code === "string" ? { code } : {}), ...(typeof errno === "number" ? { errno } : {})
      });
    }
  }
});
// The server went away (it exited, or was killed): nothing is left to answer.
process.on("disconnect", () => process.exit(0));
send({ kind: "ready" });
