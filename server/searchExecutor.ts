import { Database } from "bun:sqlite";
import { snippetIndexRowsForTests } from "./searchSnippets";
import { runSearchTask, type SearchTask } from "./searchTask";

/**
 * A search executor: a child process of the server that runs full-text searches the server planned
 * (server/searchPool.ts, T860). It is spawned with an empty environment and imports only bun:sqlite
 * and the pure search helpers (server/searchTask.ts), never the server's database, configuration or
 * start-up code: it holds no secret, and the only file it opens is the database, read-only.
 *
 * Messages from the server, one at a time:
 * - `{ open, path }`: opens `path` read-only (`query_only`, a 1 s busy timeout); replies `{ opened }`.
 * - `{ run, task }`: runs the task in one read transaction (its ranked rows and their previews see
 *   one snapshot); replies `{ id, ok, value }` or `{ id, ok: false, error }`.
 * - `{ probe }`: tests only: this process's CPU time, the rows left in its private tables, its environment's names.
 *
 * The server kills it (SIGKILL) when a search passes its deadline: bun:sqlite has no interrupt, so
 * that is the only way to stop a running statement. When the server goes away, it exits.
 */
type Inbound =
  | { kind: "open"; path: string }
  | { kind: "run"; id: number; task: SearchTask }
  | { kind: "probe"; id: number };

let conn: Database | null = null;
const send = (message: unknown) => { process.send?.(message); };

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
      const reader = conn;
      const value = reader.transaction(() => runSearchTask(reader, message.task))();
      send({ kind: "reply", id: message.id, ok: true, value });
    } catch (error) {
      send({ kind: "reply", id: message.id, ok: false, error: error instanceof Error ? error.message : String(error), name: error instanceof Error ? error.name : "Error" });
    }
  }
});
// The server went away (it exited, or was killed): nothing is left to answer.
process.on("disconnect", () => process.exit(0));
send({ kind: "ready" });
