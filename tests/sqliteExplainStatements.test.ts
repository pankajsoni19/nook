import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { Glob } from "bun";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "./support/harness";
import { explainStatementsAreOneShot } from "./support/explainStatements";

/**
 * D1742: a SQLite EXPLAIN statement that has returned its rows stays active on its connection until it is
 * reset or finalized; after the next write the connection keeps a read transaction and every checkpoint
 * fails with SQLITE_LOCKED. Tests' plan checks therefore run as one-shot statements
 * (tests/support/explainStatements.ts, loaded by the preload), and the server runs no SQLite EXPLAIN.
 */

const dir = mkdtempSync(join(tmpdir(), "nook-explain-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const checkpoint = (database: Database) => () => database.exec("PRAGMA wal_checkpoint(PASSIVE)");

function walDatabase(name: string) {
  const database = new Database(join(dir, name), { create: true, strict: true });
  database.exec("PRAGMA journal_mode = WAL");
  database.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE marks (id TEXT)");
  database.exec("CREATE VIRTUAL TABLE notes_fts USING fts5(body, content='notes', content_rowid='id')");
  database.query("INSERT INTO notes (body) VALUES (?), (?)").run("alpha one", "alpha two");
  return database;
}

describe("EXPLAIN statements never hold the connection (D1742)", () => {
  test("the preload makes them one-shot", () => {
    expect(explainStatementsAreOneShot).toBe(true);
  });

  test("a plan read through query() or prepare(), then a write: the checkpoint still succeeds", () => {
    const database = walDatabase("plans.db");
    try {
      const plans = [
        database.query("EXPLAIN QUERY PLAN SELECT n.id FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid WHERE notes_fts MATCH ? ORDER BY notes_fts.rowid DESC LIMIT 21").all("alpha"),
        database.query("EXPLAIN SELECT id FROM notes WHERE id IN (SELECT id FROM notes WHERE body = $body)").all({ body: "x" }),
        database.prepare("  EXPLAIN QUERY PLAN SELECT id FROM notes WHERE body = ?").all("x"),
        [database.query("EXPLAIN QUERY PLAN SELECT id FROM marks").get()]
      ];
      for (const rows of plans) expect(rows.length).toBeGreaterThan(0);
      // The same statement can run again.
      const statement = database.query("EXPLAIN QUERY PLAN SELECT id FROM marks");
      expect(statement.all().length).toBe(statement.all().length);
      database.query("INSERT INTO marks (id) VALUES (?)").run("after the plans");
      expect(checkpoint(database)).not.toThrow();
      database.query("SELECT COUNT(*) AS count FROM marks").get();
      expect(checkpoint(database)).not.toThrow();
    } finally {
      database.close();
    }
  });

  test("on the server's own connection too", () => {
    db.query("EXPLAIN QUERY PLAN SELECT id FROM users WHERE email = ?").all("nobody@example.test");
    db.query("UPDATE users SET display_name = display_name WHERE id = ?").run(crypto.randomUUID());
    expect(checkpoint(db)).not.toThrow();
  });

  test("other statements are untouched: a plain SELECT stays cached and reads to the end", () => {
    const database = walDatabase("plain.db");
    try {
      expect(database.query("SELECT id FROM notes ORDER BY id")).toBe(database.query("SELECT id FROM notes ORDER BY id"));
      expect(database.query("SELECT id FROM notes ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
      database.query("INSERT INTO marks (id) VALUES (?)").run("x");
      expect(checkpoint(database)).not.toThrow();
    } finally {
      database.close();
    }
  });

  test("the server runs no SQLite EXPLAIN (its EXPLAINs are ClickHouse queries of the reports module)", () => {
    const offenders: string[] = [];
    for (const path of new Glob("server/**/*.ts").scanSync({ cwd: join(import.meta.dir, "..") })) {
      const source = readFileSync(join(import.meta.dir, "..", path), "utf8");
      if (/\.(?:query|prepare|exec|run)\(\s*[`"']\s*EXPLAIN\b/i.test(source)) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});
