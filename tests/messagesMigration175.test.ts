import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { registeredMigrations } = await import("../server/migrations");
const { messagesFilesPinsMigration } = await import("../server/migrations/175_messages_files_pins");

/**
 * Migration 175 (docs/plan/MESSAGES.md §8, D1553–D1560): a fresh database and an upgrade from a
 * 174-shaped one with rows. Additive only: every earlier object keeps its SQL, every row stays; the new
 * columns get their defaults, `has_link` is backfilled, and the new triggers keep `message_files`,
 * `attachment_links` and their Undo records in step with messages.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const schema = (db: Database) => db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as Array<{ type: string; name: string; sql: string | null }>;
const at = "2026-12-01T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const count = (db: Database, sql: string) => (db.query(sql).get() as { n: number }).n;

function seed(db: Database) {
  db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, 'a@example.test', 'x', 'A', 'member', ?)").run(uuid(1), at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(uuid(10), uuid(1), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 1, ?, 'user', ?, 'see https://example.test', 'see https://example.test', ?)").run(uuid(20), uuid(10), uuid(1), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 2, ?, 'user', ?, 'no link', 'no link', ?)").run(uuid(21), uuid(10), uuid(1), at);
}

describe("migration 175", () => {
  test("a 174-shaped database with rows upgrades additively; a re-run changes nothing", () => {
    const db = migrated(174);
    seed(db);
    const before = schema(db);
    const tables = ["users", "channels", "channel_members", "messages", "message_events", "message_fts"];
    const rows = Object.fromEntries(tables.map((name) => [name, count(db, `SELECT COUNT(*) AS n FROM ${name}`)]));
    db.transaction(() => messagesFilesPinsMigration.up(db))();
    const after = schema(db);
    for (const object of before) {
      const now = after.find((item) => item.type === object.type && item.name === object.name);
      expect(now).toBeDefined();
      // ALTER TABLE ADD COLUMN rewrites the stored CREATE of the tables it extends; nothing else changes.
      if (object.type === "table" && (object.name === "messages" || object.name === "channel_members")) continue;
      expect({ name: object.name, sql: now!.sql }).toEqual({ name: object.name, sql: object.sql });
    }
    expect(Object.fromEntries(tables.map((name) => [name, count(db, `SELECT COUNT(*) AS n FROM ${name}`)]))).toEqual(rows);
    for (const name of ["message_files", "message_pins", "message_files_document", "message_pins_message", "message_pins_recent", "messages_channel_seq", "messages_author_seq", "message_files_unlinked", "messages_attachment_links_ad"]) {
      expect({ name, present: after.some((item) => item.name === name) }).toEqual({ name, present: true });
    }
    const columns = (table: string) => (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string; dflt_value: string | null }>);
    expect(columns("messages").filter((column) => column.name === "forward_json" || column.name === "has_link").map((column) => [column.name, column.dflt_value])).toEqual([["forward_json", null], ["has_link", "0"]]);
    expect(columns("channel_members").filter((column) => column.name === "starred" || column.name === "opened_seq").map((column) => [column.name, column.dflt_value])).toEqual([["starred", "0"], ["opened_seq", "0"]]);
    expect(db.query("SELECT id, has_link FROM messages ORDER BY seq").all()).toEqual([{ id: uuid(20), has_link: 1 }, { id: uuid(21), has_link: 0 }]);
    const snapshot = schema(db);
    db.transaction(() => messagesFilesPinsMigration.up(db))();
    expect(schema(db)).toEqual(snapshot);
  });

  test("fresh: the CHECKs refuse bad rows; deleting a message or a link keeps the mirror and the Undo records in step", () => {
    const db = migrated(175);
    seed(db);
    expect(() => db.query("UPDATE messages SET forward_json = '[1]' WHERE id = ?").run(uuid(20))).toThrow();
    expect(() => db.query("UPDATE messages SET forward_json = ? WHERE id = ?").run(JSON.stringify({ text: "x".repeat(262_200) }), uuid(20))).toThrow();
    expect(() => db.query("UPDATE channel_members SET starred = 2").run()).toThrow();
    db.query("INSERT INTO folders (id, owner_id, name, created_at, updated_at) VALUES (?, ?, 'F', ?, ?)").run(uuid(40), uuid(1), at, at);
    db.query(`INSERT INTO documents (id, owner_id, folder_id, name, mime_type, preview_kind, size_bytes, sha256, created_at, updated_at)
      VALUES (?, ?, ?, 'a.png', 'image/png', 'image', 3, ?, ?, ?)`).run(uuid(30), uuid(1), uuid(40), "0".repeat(64), at, at);
    expect(() => db.query("INSERT INTO message_files (message_id, document_id, position, width, height) VALUES (?, ?, 0, 10, NULL)").run(uuid(20), uuid(30))).toThrow();
    expect(() => db.query("INSERT INTO message_files (message_id, document_id, position, width, height) VALUES (?, ?, 0, 60000, 10)").run(uuid(20), uuid(30))).toThrow();
    const link = () => {
      db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, position, linked_by, created_at) VALUES ('message', ?, ?, 0, ?, ?)").run(uuid(20), uuid(30), uuid(1), at);
      db.query("INSERT INTO message_files (message_id, document_id, position, width, height) VALUES (?, ?, 0, 10, 20)").run(uuid(20), uuid(30));
      db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(uuid(10), uuid(20), uuid(1), at);
    };
    link();
    db.query("DELETE FROM attachment_links WHERE host_kind = 'message' AND host_id = ?").run(uuid(20));
    expect(count(db, "SELECT COUNT(*) AS n FROM message_files")).toBe(0);
    db.query("INSERT INTO message_files (message_id, document_id, position, width, height) VALUES (?, ?, 0, 10, 20)").run(uuid(20), uuid(30));
    db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, position, linked_by, created_at) VALUES ('message', ?, ?, 0, ?, ?)").run(uuid(20), uuid(30), uuid(1), at);
    db.query("DELETE FROM messages WHERE id = ?").run(uuid(20));
    expect([count(db, "SELECT COUNT(*) AS n FROM message_files"), count(db, "SELECT COUNT(*) AS n FROM attachment_links"), count(db, "SELECT COUNT(*) AS n FROM message_pins")]).toEqual([0, 0, 0]);
  }, HEAVY_TEST_TIMEOUT_MS);
});
