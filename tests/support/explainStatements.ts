import { Database, type Statement } from "bun:sqlite";

/**
 * SQLite EXPLAIN statements in tests are prepared, run and finalized in one go (D1742).
 *
 * Verified with Bun 1.4.2 (SQLite 3.53.2): an `EXPLAIN …` or `EXPLAIN QUERY PLAN …` statement that has
 * returned all its rows is still an ACTIVE statement of its connection until it is reset or finalized
 * (SQLite lists the program without halting it), and bun:sqlite resets a statement only when it runs it
 * again. `db.query()` caches the statement, so after the next write on that connection the read
 * transaction stays open and every `PRAGMA wal_checkpoint` fails with SQLITE_LOCKED ("database table is
 * locked") until the cache evicts the statement and the garbage collector finalizes it. In the one-process
 * suite that turned a plan check in one file into a canary failure in a later one, depending on order and
 * timing. The server never runs a SQLite EXPLAIN (tests/sqliteExplainStatements.test.ts guards that), so
 * this concerns tests only: `query()` and `prepare()` of an EXPLAIN return a statement whose every run
 * prepares a fresh one, runs it and finalizes it.
 */
const EXPLAIN_SQL = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*EXPLAIN\b/i;
const ONE_SHOT = ["all", "get", "values", "run"] as const;

type Prepare = (this: Database, sql: string, ...rest: unknown[]) => Statement;
const prototype = Database.prototype as unknown as { query: Prepare; prepare: Prepare; __explainOneShot?: true };

if (!prototype.__explainOneShot) {
  prototype.__explainOneShot = true;
  const originalPrepare = prototype.prepare;
  const originalQuery = prototype.query;
  const oneShot = function (this: Database, statement: Statement, sql: string, rest: unknown[]) {
    for (const name of ONE_SHOT) {
      (statement as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
        const fresh = originalPrepare.call(this, sql, ...rest) as unknown as Record<string, (...values: unknown[]) => unknown> & Statement;
        try {
          return fresh[name]!(...args);
        } finally {
          fresh.finalize();
        }
      };
    }
    return statement;
  };
  // The statement returned is never stepped itself, so it never holds the connection.
  prototype.prepare = function (sql, ...rest) {
    const statement = originalPrepare.call(this, sql, ...rest);
    return EXPLAIN_SQL.test(sql) ? oneShot.call(this, statement, sql, rest) : statement;
  };
  prototype.query = function (sql, ...rest) {
    if (!EXPLAIN_SQL.test(sql)) return originalQuery.call(this, sql, ...rest);
    return oneShot.call(this, originalPrepare.call(this, sql), sql, []);
  };
}

export const explainStatementsAreOneShot = true;
