import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { messagesActivitySeqMigration } = await import("../server/migrations/178_messages_activity_seq");

/**
 * Migration 178 (docs/plan/MESSAGES.md §11.2, D1595): `messages.activity_seq`, a thread reply's
 * activity mark (an agent's answer written after its place). ALTER only; every existing row keeps its
 * values with the mark NULL; re-running changes nothing.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const at = "2026-12-09T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;

function seed(db: Database) {
  db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, 'a@example.test', 'x', 'A', 'member', ?)").run(uuid(1), at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 1, ?, 'user', ?, 'hi', 'hi', ?)").run(uuid(20), uuid(10), uuid(1), at);
}

describe("migration 178", () => {
  test("is registered right after 177", () => {
    const ids = registeredMigrations.map((item) => item.id);
    expect(ids.slice(ids.indexOf(177), ids.indexOf(177) + 2)).toEqual([177, 178]);
  });

  test("a 177-shaped database with rows upgrades; rows keep their values; the CHECK holds; a re-run changes nothing", () => {
    const db = migrated(177);
    seed(db);
    db.transaction(() => messagesActivitySeqMigration.up(db))();
    expect(db.query("SELECT seq, body_md, activity_seq FROM messages").get()).toEqual({ seq: 1, body_md: "hi", activity_seq: null });
    db.query("UPDATE messages SET activity_seq = 7 WHERE id = ?").run(uuid(20));
    expect(() => db.query("UPDATE messages SET activity_seq = 0 WHERE id = ?").run(uuid(20))).toThrow();
    const schema = db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    db.transaction(() => messagesActivitySeqMigration.up(db))();
    expect(db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()).toEqual(schema);
  });
});
