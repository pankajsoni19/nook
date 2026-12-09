import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { messagesAgentsMigration } = await import("../server/migrations/177_messages_agents");

/**
 * Migration 177 (docs/plan/MESSAGES.md §10, D1580–D1587): a fresh database and an upgrade from a
 * 176-shaped one with rows. `messages` gains the agent-reply columns by ALTER; agent mentions get their
 * own table, cascading with the message and the agent; `agents` gains the owner's knowledge switch
 * (off); `team_settings` takes the `messages_agents` key. Re-running changes nothing.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const at = "2026-12-08T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const columns = (db: Database, table: string) => (db.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name);

function seed(db: Database) {
  db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, 'a@example.test', 'x', 'A', 'member', ?)").run(uuid(1), at);
  db.query("INSERT INTO agents (id, owner_id, name, created_at, updated_at) VALUES (?, ?, 'Helper', ?, ?)").run(uuid(5), uuid(1), at, at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 1, ?, 'user', ?, 'hi', 'hi', ?)").run(uuid(20), uuid(10), uuid(1), at);
}

describe("migration 177", () => {
  test("is registered right after 176", () => {
    const ids = registeredMigrations.map((item) => item.id);
    expect(ids.slice(ids.indexOf(176), ids.indexOf(176) + 2)).toEqual([176, 177]);
  });

  test("a 176-shaped database with rows upgrades; rows keep their values; a re-run changes nothing", () => {
    const db = migrated(176);
    seed(db);
    db.transaction(() => messagesAgentsMigration.up(db))();
    expect(columns(db, "messages")).toEqual(expect.arrayContaining(["agent_id", "agent_name", "agent_icon", "agent_color", "run_by_user_id", "agent_run_id", "agent_state", "agent_error"]));
    expect(db.query("SELECT body_md, agent_id, agent_state FROM messages").get()).toEqual({ body_md: "hi", agent_id: null, agent_state: null });
    expect(db.query("SELECT messages_knowledge FROM agents").get()).toEqual({ messages_knowledge: 0 });
    const schema = db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    db.transaction(() => messagesAgentsMigration.up(db))();
    expect(db.query("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all()).toEqual(schema);
  });

  test("a fresh database: the CHECKs, the mention table's cascades, and the setting key", () => {
    const db = migrated(177);
    seed(db);
    const reply = (id: number, state: string | null, error: string | null = null) => db.query(`INSERT INTO messages (id, seq, channel_id, thread_root_id, author_kind, author_user_id, body_md, text_fallback, created_at, agent_id, agent_name, run_by_user_id, agent_run_id, agent_state, agent_error)
      VALUES (?, ?, ?, ?, 'user', NULL, '', '', ?, ?, 'Helper', ?, ?, ?, ?)`).run(uuid(id), id, uuid(10), uuid(20), at, uuid(5), uuid(1), uuid(90 + id), state, error);
    reply(30, "running");
    expect(() => reply(31, "thinking")).toThrow();
    expect(() => reply(32, "failed", "not a code")).toThrow();
    reply(33, "failed", "MODEL_UNAVAILABLE");
    expect(() => db.query("UPDATE messages SET agent_color = 'red' WHERE id = ?").run(uuid(30))).toThrow();
    db.query("INSERT INTO message_agent_mentions (message_id, agent_id, run_id, reply_id, created_at) VALUES (?, ?, ?, ?, ?)").run(uuid(20), uuid(5), uuid(91), uuid(30), at);
    // The reply goes: the mention stays, its reply id cleared.
    db.query("DELETE FROM messages WHERE id = ?").run(uuid(30));
    expect(db.query("SELECT reply_id FROM message_agent_mentions").get()).toEqual({ reply_id: null });
    // The agent is purged: its mention goes, the reply keeps its name snapshot.
    db.query("DELETE FROM agents WHERE id = ?").run(uuid(5));
    expect(db.query("SELECT COUNT(*) AS n FROM message_agent_mentions").get()).toEqual({ n: 0 });
    expect(db.query("SELECT agent_id, agent_name FROM messages WHERE id = ?").get(uuid(33))).toEqual({ agent_id: null, agent_name: "Helper" });
    // The channel is purged: everything of it goes.
    db.query("DELETE FROM channels WHERE id = ?").run(uuid(10));
    expect(db.query("SELECT COUNT(*) AS n FROM messages").get()).toEqual({ n: 0 });
    db.query("INSERT INTO team_settings (key, value_json, revision, updated_by, updated_at) VALUES ('messages_agents', 'true', 1, ?, ?)").run(uuid(1), at);
    expect(db.query("SELECT value_json FROM team_settings WHERE key = 'messages_agents'").get()).toEqual({ value_json: "true" });
  });
});
