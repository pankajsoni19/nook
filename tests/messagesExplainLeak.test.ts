import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explainRows, queryPlan } from "./support/queryPlan";

/**
 * MSG-F: the SQLITE_LOCKED flake (tests/agentsSecrets.test.ts after tests/messagesOperators.test.ts). An
 * EXPLAIN statement left in bun:sqlite's `db.query` cache keeps the connection's main b-tree in a
 * transaction after the next write, so `PRAGMA wal_checkpoint` on that connection fails until the
 * statement is finalized. Product code runs no SQLite EXPLAIN; tests use tests/support/queryPlan.ts.
 */

const walDb = () => {
  const dir = mkdtempSync(join(tmpdir(), "nook-explain-"));
  const db = new Database(join(dir, "x.sqlite"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE m (seq INTEGER PRIMARY KEY, channel_id TEXT); CREATE INDEX m_cs ON m (channel_id, seq)");
  return { db, done: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
};
const checkpoint = (db: Database) => { db.exec("PRAGMA wal_checkpoint(PASSIVE)"); };

describe("EXPLAIN statements and checkpoints", () => {
  test("a cached EXPLAIN locks the next checkpoint after a write; the finalized helper does not", () => {
    const sql = "SELECT seq FROM m WHERE channel_id = ? ORDER BY seq DESC LIMIT 1";
    const cached = walDb();
    cached.db.query(`EXPLAIN QUERY PLAN ${sql}`).all("a");
    cached.db.query("INSERT INTO m (channel_id) VALUES ('a')").run();
    // Documents the mechanism (Bun 1.4.2); if Bun stops leaking, this line may go, the helper stays.
    expect(() => checkpoint(cached.db)).toThrow(/locked/);
    cached.done();

    const helped = walDb();
    expect(queryPlan(helped.db, sql, " | ", "a")).toContain("m_cs");
    expect(explainRows(helped.db, `EXPLAIN ${sql}`, "a").length).toBeGreaterThan(0);
    helped.db.query("INSERT INTO m (channel_id) VALUES ('a')").run();
    expect(() => checkpoint(helped.db)).not.toThrow();
    helped.done();
  });

  test("no test caches an EXPLAIN on the shared database", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(import.meta.dir)) {
      if (!name.endsWith(".ts")) continue;
      const text = readFileSync(join(import.meta.dir, name), "utf8");
      if (/from "\.\/support\/harness"/.test(text) && /(?<![.\w])db\.query\(\s*`EXPLAIN\b/.test(text)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });
});
