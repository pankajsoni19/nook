import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createUser, db, type Session } from "./support/harness";
import { pool } from "./support/searchKinds";

/**
 * The search executors' SQL check refuses writes and schema changes as keywords (outside strings,
 * quoted names and comments) and the `pragma_…` table-valued functions; the chat search's full-text
 * step keeps the newest live chats when more than 500 match, the same inline and in an executor.
 */
const { refusedSearchSql } = await import("../server/searchTask");
const { planChatSearch } = await import("../server/agents/chats");

const before = pool.searchPoolSettingsForTests();
afterAll(() => pool.configureSearchPoolForTests(before));

describe("refusedSearchSql", () => {
  test("refuses write and schema keywords and pragma_ functions", () => {
    for (const sql of [
      "SELECT 1; INSERT INTO t VALUES (1)",
      "WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x",
      "WITH x AS (SELECT 1) UPDATE t SET a = 1",
      "WITH x AS (SELECT 1) DELETE FROM t",
      "WITH x AS (SELECT 1) REPLACE INTO t VALUES (1)",
      "SELECT 1 /* */ ; CREATE TABLE t (a)",
      "SELECT * FROM t WHERE 0 UNION SELECT 1 FROM (SELECT 1) DROP",
      "SELECT 1 FROM t -- x\n ALTER TABLE t ADD b",
      "SELECT name FROM pragma_table_info('notes')",
      "SELECT * FROM PRAGMA_database_list"
    ]) expect({ sql, refused: refusedSearchSql(sql) }).toEqual({ sql, refused: "A search runs only a SELECT" });
  });
  test("allows the words inside strings, quoted names and comments, in longer names, and the replace() function", () => {
    for (const sql of [
      "SELECT 'insert; update; delete' AS a",
      "SELECT \"update\", [delete], `create` FROM (SELECT 1 AS \"update\", 2 AS [delete], 3 AS `create`)",
      "SELECT 1 -- DROP TABLE t",
      "SELECT 1 /* ALTER TABLE t */",
      "SELECT replace(title, 'a', 'b'), json_replace('{}', '$.a', 1), updated_at, deleted_at, created_at FROM notes",
      "SELECT REPLACE (title, 'a', 'b') FROM notes",
      "SELECT 'pragma_table_info' AS a"
    ]) expect({ sql, refused: refusedSearchSql(sql) }).toEqual({ sql, refused: null });
  });
});

describe("the chat search's full-text step", () => {
  let me: Session;
  beforeAll(async () => { me = await createUser("Chat order"); });

  test("past 500 matches it keeps the newest live chats, pinned first, the same inline and in an executor", async () => {
    const term = `co${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    const chat = db.query("INSERT INTO chats (id, owner_id, title, pinned, created_at, updated_at, deleted_at) VALUES (?, ?, 'Chat', ?, ?, ?, ?)");
    const insert = db.query("INSERT INTO chat_fts (chat_id, owner_id, title, body) VALUES (?, ?, ?, ?)");
    // 520 chats indexed oldest first (rowid order = oldest first), one old pinned one, one binned new one.
    const ids = Array.from({ length: 520 }, (_, at) => `c${String(at).padStart(4, "0")}-${crypto.randomUUID()}`);
    const binned = crypto.randomUUID();
    db.transaction(() => {
      ids.forEach((id, at) => {
        const time = new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString();
        chat.run(id, me.userId, at === 3 ? 1 : 0, time, time, null);
        insert.run(id, me.userId, "", `${term} message ${at}`);
      });
      chat.run(binned, me.userId, 0, "2027-01-01T00:00:00.000Z", "2027-01-01T00:00:00.000Z", "2027-01-02T00:00:00.000Z");
      insert.run(binned, me.userId, "", `${term} binned`);
    })();
    const task = planChatSearch(me.userId, term)!;
    pool.configureSearchPoolForTests({ workers: 0 });
    const inline = (await pool.runSearch(task, me.userId)).rows.map((row) => row.chat_id as string);
    pool.configureSearchPoolForTests({ workers: 1, deadlineMs: 10_000 });
    await pool.searchPoolReadyForTests();
    const executed = (await pool.runSearch(task, me.userId)).rows.map((row) => row.chat_id as string);
    expect(executed).toEqual(inline);
    expect(inline).toHaveLength(500);
    // The pinned one first, then the newest 499; the oldest 20 (but the pinned one) and the binned one are left out.
    expect(inline[0]).toBe(ids[3]);
    expect(inline.slice(1)).toEqual([...ids].reverse().slice(0, 499));
    expect(inline).not.toContain(binned);
    expect(inline).not.toContain(ids[0]);
  }, 30_000);
});
