import type { Database, SQLQueryBindings } from "bun:sqlite";

/**
 * Runs an `EXPLAIN` / `EXPLAIN QUERY PLAN` statement on a prepared (not cached) statement and finalizes
 * it. Under Bun 1.4.2 an EXPLAIN statement kept in `db.query`'s cache stays an active statement on the
 * connection: after the next write the main b-tree stays in a transaction, and every later
 * `PRAGMA wal_checkpoint` on the shared test database fails with SQLITE_LOCKED (the MSG-F flake between
 * tests/messagesOperators.test.ts and tests/agentsSecrets.test.ts). Never `db.query()` an EXPLAIN on the
 * shared database; use this.
 */
export function explainRows<T = Record<string, unknown>>(db: Database, sql: string, ...params: SQLQueryBindings[]): T[] {
  const statement = db.prepare(sql);
  try {
    return statement.all(...(params as [SQLQueryBindings])) as T[];
  } finally {
    statement.finalize();
  }
}

/** The `detail` column of `EXPLAIN QUERY PLAN <sql>`, joined with `separator`. */
export const queryPlan = (db: Database, sql: string, separator: string, ...params: SQLQueryBindings[]) =>
  explainRows<{ detail: string }>(db, `EXPLAIN QUERY PLAN ${sql}`, ...params).map((row) => row.detail).join(separator);
