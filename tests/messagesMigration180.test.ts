import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { messagesAuditIndexesMigration } = await import("../server/migrations/180_messages_audit_indexes");

/**
 * Migration 180 (review F, H1, D1603): three partial indexes on `agent_runs` for the runs agents make in
 * Messages (`via = 'chat'`, no chat, label `messages`): by time, by agent and by runner. Indexes only;
 * every row is kept; a Chat turn or an API run is never in them; a re-run changes nothing.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const NAMES = ["agent_runs_messages_agent", "agent_runs_messages_time", "agent_runs_messages_user"];
const indexes = (db: Database) => (db.query("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_runs' AND name LIKE 'agent_runs_messages_%' ORDER BY name").all() as Array<{ name: string; sql: string }>);

describe("migration 180", () => {
  test("is registered right after 179", () => {
    const ids = registeredMigrations.map((item) => item.id);
    expect(ids.slice(ids.indexOf(179), ids.indexOf(179) + 2)).toEqual([179, 180]);
  });

  test("a 179-shaped database gains the three partial indexes, rows kept; a re-run changes nothing", () => {
    const db = migrated(179);
    expect(indexes(db)).toEqual([]);
    const before = db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'agent_runs_messages_%' ORDER BY type, name").all();
    db.transaction(() => messagesAuditIndexesMigration.up(db))();
    const after = indexes(db);
    expect(after.map((index) => index.name)).toEqual(NAMES);
    for (const index of after) expect(index.sql).toContain("WHERE via = 'chat' AND chat_id IS NULL AND label = 'messages'");
    expect(db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'agent_runs_messages_%' ORDER BY type, name").all()).toEqual(before);
    db.transaction(() => messagesAuditIndexesMigration.up(db))();
    expect(indexes(db)).toEqual(after);
    db.close();
  });

  test("only Messages runs are in them", () => {
    const db = migrated(180);
    db.exec("PRAGMA foreign_keys = OFF");
    const insert = db.query(`INSERT INTO agent_runs (id, via, agent_id, agent_revision, prompt_sha256, preamble_version, chat_id, user_id, key_id, provider_id, model, status, label, queued_at)
      VALUES (?, ?, 'a', 1, ?, 1, ?, 'u', ?, 'p', 'm', 'ok', ?, '2026-12-10T00:00:00.000Z')`);
    insert.run("chat-turn", "chat", "0".repeat(64), "c1", null, null);
    insert.run("api-run", "api", "0".repeat(64), null, "k1", "messages");
    insert.run("messages-run", "chat", "0".repeat(64), null, null, "messages");
    for (const name of NAMES) {
      expect(db.query(`SELECT id FROM agent_runs INDEXED BY ${name} WHERE via = 'chat' AND chat_id IS NULL AND label = 'messages'`).all()).toEqual([{ id: "messages-run" }]);
    }
    db.close();
  });
});
