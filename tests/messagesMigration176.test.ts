import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { messagesWebhooksMigration } = await import("../server/migrations/176_messages_webhooks");

/**
 * Migration 176 (docs/plan/MESSAGES.md §9, D1569–D1576): a fresh database and an upgrade from a
 * 175-shaped one with rows. `message_events` is rebuilt for `block_action` with every row kept and its
 * id counter carried over (ids are cursors: never backwards, never reused, even after a sweep);
 * `messages` gains its webhook columns by ALTER; the webhook tables cascade from `channels`; the two
 * workspace setting keys are accepted.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const at = "2026-12-01T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const count = (db: Database, sql: string) => (db.query(sql).get() as { n: number }).n;
const sequence = (db: Database) => (db.query("SELECT seq FROM sqlite_sequence WHERE name = 'message_events'").get() as { seq: number } | null)?.seq ?? 0;

function seed(db: Database) {
  db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, 'a@example.test', 'x', 'A', 'member', ?)").run(uuid(1), at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(uuid(10), uuid(1), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 1, ?, 'user', ?, 'hi', 'hi', ?)").run(uuid(20), uuid(10), uuid(1), at);
  for (let index = 0; index < 6; index += 1) {
    db.query("INSERT INTO message_events (channel_id, type, message_id, actor_id, target_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(uuid(10), index % 2 ? "read.updated" : "message.created", uuid(20), uuid(1), index % 2 ? uuid(1) : null, at);
  }
  // The newest rows were swept: the counter (6) is above the highest id kept (4).
  db.exec("DELETE FROM message_events WHERE id > 4");
}

describe("migration 176", () => {
  test("is registered after 175", () => {
    const ids = registeredMigrations.map((item) => item.id);
    expect(ids.slice(ids.indexOf(175), ids.indexOf(175) + 2)).toEqual([175, 176]);
  });

  test("a 175-shaped database with rows upgrades; event ids keep counting from where they were; a re-run changes nothing", () => {
    const db = migrated(175);
    seed(db);
    const before = db.query("SELECT * FROM message_events ORDER BY id").all();
    expect(sequence(db)).toBe(6);
    db.transaction(() => messagesWebhooksMigration.up(db))();
    expect(db.query("SELECT id, channel_id, type, message_id, actor_id, target_user_id, created_at FROM message_events ORDER BY id").all()).toEqual(before);
    expect(sequence(db)).toBe(6);
    db.query("INSERT INTO message_events (channel_id, type, created_at) VALUES (?, 'channel.updated', ?)").run(uuid(10), at);
    expect((db.query("SELECT MAX(id) AS id FROM message_events").get() as { id: number }).id).toBe(7);
    // Indexes kept.
    const indexes = (db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'message_events' AND sql IS NOT NULL").all() as Array<{ name: string }>).map((row) => row.name).sort();
    expect(indexes).toEqual(["message_events_channel", "message_events_created", "message_events_target"]);
    const schema = db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    db.transaction(() => messagesWebhooksMigration.up(db))();
    expect(db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()).toEqual(schema);
    expect(db.query("SELECT webhook_id, webhook_name, dropped_parts, updated_at FROM messages").get()).toEqual({ webhook_id: null, webhook_name: null, dropped_parts: 0, updated_at: null });
    expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  test("a database that ran the earlier 176 (no url_hash, no message index) gets them when 176 runs again", () => {
    const db = migrated(176);
    db.exec("DROP INDEX message_webhook_deliveries_message");
    db.exec("ALTER TABLE message_webhook_deliveries DROP COLUMN url_hash");
    db.transaction(() => messagesWebhooksMigration.up(db))();
    expect((db.query("PRAGMA table_info(message_webhook_deliveries)").all() as Array<{ name: string }>).map((row) => row.name)).toContain("url_hash");
    expect(db.query("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'message_webhook_deliveries_message'").get()).not.toBeNull();
  });

  test("block_action needs an addressee, a message and a detail; the setting keys are accepted; tables refuse bad rows", () => {
    const db = migrated(176);
    seed(db);
    const event = db.query("INSERT INTO message_events (channel_id, type, message_id, actor_id, target_user_id, created_at, detail_json) VALUES (?, 'block_action', ?, ?, ?, ?, ?)");
    expect(() => event.run(uuid(10), uuid(20), uuid(1), null, at, "{}")).toThrow();
    expect(() => event.run(uuid(10), uuid(20), uuid(1), uuid(1), at, null)).toThrow();
    expect(() => event.run(uuid(10), uuid(20), uuid(1), uuid(1), at, JSON.stringify({ actionId: "a", value: "v".repeat(5000) }))).toThrow();
    event.run(uuid(10), uuid(20), uuid(1), uuid(1), at, JSON.stringify({ actionId: "a", value: "v" }));
    for (const key of ["messages_incoming_webhooks", "messages_outgoing_webhooks"]) db.query("INSERT INTO team_settings (key, value_json, updated_at) VALUES (?, 'true', ?)").run(key, at);
    expect(() => db.query("INSERT INTO team_settings (key, value_json, updated_at) VALUES ('messages_other', 'true', ?)").run(at)).toThrow();
    const hook = db.query("INSERT INTO message_webhooks (id, channel_id, direction, name, created_by, token_hash, token_prefix, url, secret_ct, created_at, updated_at) VALUES (?, ?, ?, 'Hook', ?, ?, ?, ?, ?, ?, ?)");
    // An incoming one without a hash, an outgoing one without a URL or secret, a hash that is not hex: refused.
    expect(() => hook.run(uuid(30), uuid(10), "incoming", uuid(1), null, null, null, null, at, at)).toThrow();
    expect(() => hook.run(uuid(30), uuid(10), "outgoing", uuid(1), null, null, null, null, at, at)).toThrow();
    expect(() => hook.run(uuid(30), uuid(10), "incoming", uuid(1), "Z".repeat(64), "abcdefgh", null, null, at, at)).toThrow();
    hook.run(uuid(30), uuid(10), "incoming", uuid(1), "a".repeat(64), "abcdefgh", null, null, at, at);
    hook.run(uuid(31), uuid(10), "outgoing", uuid(1), null, null, "https://hooks.example.test/x", "v1:a:b:c", at, at);
    db.query("INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, payload, next_at, created_at) VALUES (?, ?, 'ping', '{}', ?, ?)").run(uuid(40), uuid(31), at, at);
    expect(() => db.query("INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, payload, next_at, created_at) VALUES (?, ?, 'ping', ?, ?, ?)").run(uuid(41), uuid(31), JSON.stringify({ x: "y".repeat(140_000) }), at, at)).toThrow();
    db.query("UPDATE messages SET webhook_id = ?, webhook_name = 'Hook', author_user_id = NULL WHERE id = ?").run(uuid(30), uuid(20));
    // A purged channel takes its webhooks, deliveries, messages and events with it.
    db.query("DELETE FROM messages WHERE channel_id = ?").run(uuid(10));
    db.query("DELETE FROM channels WHERE id = ?").run(uuid(10));
    for (const table of ["message_webhooks", "message_webhook_deliveries", "message_events", "messages"]) expect(count(db, `SELECT COUNT(*) AS n FROM ${table}`)).toBe(0);
  });
});
