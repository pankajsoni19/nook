import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpuMs, HEAVY_TEST_TIMEOUT_MS } from "./support/cpuTime";

const { registeredMigrations, registeredMigrationIds } = await import("../server/migrations");
const { messagesReachMigration } = await import("../server/migrations/173_messages_reach");
const { reactionsEmojiKeysMigration } = await import("../server/migrations/174_reactions_emoji_keys");

/**
 * Migrations 173 and 174 (docs/plan/MESSAGES.md §7.8): a fresh database and an upgrade from a
 * 172-shaped one with rows. 173 adds the DM key, hidden, mentions, thread follows and the message
 * index (backfilled); 174 rebuilds `reactions` with the wider key CHECK, keeping every row, the
 * primary key, WITHOUT ROWID and its index, and the other tables' cleanup triggers keep working.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const schema = (db: Database) => (db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as Array<{ type: string; name: string; tbl_name: string; sql: string | null }>);
const at = "2026-12-01T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;

function seed(db: Database) {
  for (const n of [1, 2]) db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, ?, 'x', ?, 'member', ?)").run(uuid(n), `u${n}@example.test`, `User ${n}`, at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").run(uuid(10), uuid(1), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 1, ?, 'user', ?, 'hello café world', 'hello café world', ?)").run(uuid(20), uuid(10), uuid(1), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, 2, ?, 'user', ?, 'second', 'second', ?)").run(uuid(21), uuid(10), uuid(2), at);
  db.query("INSERT INTO messages (id, seq, channel_id, author_kind, system_json, created_at) VALUES (?, 3, ?, 'system', '{\"type\":\"joined\"}', ?)").run(uuid(22), uuid(10), at);
  for (const [target, user, emoji] of [[uuid(20), uuid(1), "thumbs_up"], [uuid(20), uuid(2), "heart"], [uuid(21), uuid(1), "tada"]] as const) {
    db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, ?, ?)").run(target, user, emoji, at);
  }
  db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('card_comment', ?, ?, 'eyes', ?)").run(uuid(30), uuid(1), at);
}

describe("migrations 173 and 174", () => {
  test("are registered last, in order", () => {
    const from = registeredMigrationIds.indexOf(172);
    expect(registeredMigrationIds.slice(from, from + 6)).toEqual([172, 173, 174, 175, 176, 177]);
    expect(registeredMigrationIds.slice(from + 6).every((id) => id > 177)).toBe(true);
  });

  test("a 172-shaped database with rows upgrades; every row and schema object outside the change is kept", () => {
    const db = migrated(172);
    seed(db);
    const before = schema(db);
    const reactionsBefore = db.query("SELECT * FROM reactions ORDER BY target_kind, target_id, user_id, emoji").all();
    const counts = (names: string[]) => Object.fromEntries(names.map((name) => [name, (db.query(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n]));
    const tables = ["users", "channels", "channel_members", "messages", "reactions", "message_events"];
    const countsBefore = counts(tables);
    db.transaction(() => messagesReachMigration.up(db))();
    db.transaction(() => reactionsEmojiKeysMigration.up(db))();
    expect(counts(tables)).toEqual(countsBefore);
    expect(db.query("SELECT * FROM reactions ORDER BY target_kind, target_id, user_id, emoji").all()).toEqual(reactionsBefore);
    const after = schema(db);
    // Every object that existed is still there with the same SQL, except reactions' own CREATE (the CHECK).
    for (const object of before) {
      const now = after.find((item) => item.type === object.type && item.name === object.name);
      expect(now).toBeDefined();
      if (object.type === "table" && object.name === "reactions") continue;
      if (object.type === "table" && (object.name === "channels" || object.name === "channel_members")) continue;
      expect({ name: object.name, sql: now!.sql }).toEqual({ name: object.name, sql: object.sql });
    }
    const reactionsSql = after.find((item) => item.name === "reactions")!.sql!;
    expect(reactionsSql).toContain("CHECK (length(emoji) BETWEEN 1 AND 64 AND emoji NOT GLOB '*[^a-z0-9_+-]*')");
    expect(reactionsSql).toContain("PRIMARY KEY (target_kind, target_id, user_id, emoji)");
    expect(reactionsSql).toContain("WITHOUT ROWID");
    expect(reactionsSql.replace("BETWEEN 1 AND 64 AND emoji NOT GLOB '*[^a-z0-9_+-]*'", "BETWEEN 1 AND 24 AND emoji NOT GLOB '*[^a-z_]*'").replace('CREATE TABLE "reactions"', "CREATE TABLE reactions"))
      .toBe(before.find((item) => item.name === "reactions")!.sql!);
    expect(after.find((item) => item.name === "idx_reactions_user")!.sql).toBe(before.find((item) => item.name === "idx_reactions_user")!.sql);
    // New objects.
    for (const name of ["message_mentions", "thread_follows", "message_fts", "channels_dm_key", "message_mentions_user", "thread_follows_user", "message_fts_purge"]) {
      expect({ name, present: after.some((item) => item.name === name) }).toEqual({ name, present: true });
    }
    expect((db.query("PRAGMA table_info(channels)").all() as Array<{ name: string }>).some((column) => column.name === "dm_key")).toBe(true);
    expect((db.query("PRAGMA table_info(channel_members)").all() as Array<{ name: string; dflt_value: string }>).find((column) => column.name === "hidden")?.dflt_value).toBe("0");
    // The FTS backfill: live user messages, diacritics folded, prefixes.
    expect(db.query("SELECT rowid AS seq FROM message_fts WHERE message_fts MATCH '\"cafe\"*' ORDER BY rowid").all()).toEqual([{ seq: 1 }]);
    expect((db.query("SELECT COUNT(*) AS n FROM message_fts").get() as { n: number }).n).toBe(2);
    // New keys fit; bad ones do not.
    db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, '+1', ?)").run(uuid(21), uuid(2), at);
    db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, 'e-mail_100', ?)").run(uuid(21), uuid(2), at);
    for (const bad of ["A", "a b", "a.b", "", "x".repeat(65)]) {
      expect(() => db.query("INSERT INTO reactions (target_kind, target_id, user_id, emoji, created_at) VALUES ('message', ?, ?, ?, ?)").run(uuid(21), uuid(1), bad, at)).toThrow();
    }
    // The cleanup triggers on other tables still remove reactions; the FTS trigger removes index rows.
    db.query("DELETE FROM messages WHERE id = ?").run(uuid(21));
    expect(db.query("SELECT COUNT(*) AS n FROM reactions WHERE target_id = ?").get(uuid(21))).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM message_fts WHERE rowid = 2").get()).toEqual({ n: 0 });
    expect(db.query("SELECT COUNT(*) AS n FROM message_fts").get()).toEqual({ n: 1 });
    // The DM key is unique and shaped; mentions and follows go with their message.
    const key = [uuid(1), uuid(2)].join(",");
    db.query("INSERT INTO channels (id, kind, name, dm_key, created_at, updated_at) VALUES (?, 'dm', NULL, ?, ?, ?)").run(uuid(11), key, at, at);
    expect(() => db.query("INSERT INTO channels (id, kind, name, dm_key, created_at, updated_at) VALUES (?, 'dm', NULL, ?, ?, ?)").run(uuid(12), key, at, at)).toThrow();
    expect(() => db.query("INSERT INTO channels (id, kind, name, dm_key, created_at, updated_at) VALUES (?, 'dm', NULL, 'not a key', ?, ?)").run(uuid(13), at, at)).toThrow();
    db.query("INSERT INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, 'user')").run(uuid(20), uuid(2));
    db.query("INSERT INTO thread_follows (root_id, user_id) VALUES (?, ?)").run(uuid(20), uuid(2));
    expect(() => db.query("INSERT INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, 'group')").run(uuid(20), uuid(1))).toThrow();
    db.query("DELETE FROM messages WHERE id = ?").run(uuid(20));
    expect(db.query("SELECT (SELECT COUNT(*) FROM message_mentions) + (SELECT COUNT(*) FROM thread_follows) AS n").get()).toEqual({ n: 0 });
    // Re-running changes nothing.
    const settled = schema(db);
    db.transaction(() => messagesReachMigration.up(db))();
    db.transaction(() => reactionsEmojiKeysMigration.up(db))();
    expect(schema(db)).toEqual(settled);
    db.close();
  });

  test("a database that ran the early 173 (message_id-keyed index, no unfollowed) is repaired by re-running it", () => {
    const db = migrated(172);
    seed(db);
    // The early build's objects, as some development and QA databases have them.
    db.exec(`CREATE TABLE thread_follows (
        root_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        following INTEGER NOT NULL DEFAULT 1 CHECK (following IN (0,1)),
        last_read_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
        PRIMARY KEY (root_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE VIRTUAL TABLE message_fts USING fts5(message_id UNINDEXED, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
      CREATE TRIGGER message_fts_purge AFTER DELETE ON messages BEGIN DELETE FROM message_fts WHERE message_id = OLD.id; END;`);
    db.query("INSERT INTO message_fts (message_id, body) VALUES (?, 'hello café world')").run(uuid(20));
    db.query("INSERT INTO thread_follows (root_id, user_id, following) VALUES (?, ?, 0)").run(uuid(20), uuid(2));
    db.transaction(() => messagesReachMigration.up(db))();
    expect((db.query("SELECT name FROM pragma_table_info('message_fts')").all() as Array<{ name: string }>).map((column) => column.name)).toEqual(["body"]);
    expect((db.query("SELECT sql FROM sqlite_master WHERE name = 'message_fts_purge'").get() as { sql: string }).sql).toContain("rowid = OLD.seq");
    expect(db.query("SELECT rowid AS seq, body FROM message_fts ORDER BY rowid").all()).toEqual([{ seq: 1, body: "hello café world" }, { seq: 2, body: "second" }]);
    expect(db.query("SELECT following, unfollowed FROM thread_follows").all()).toEqual([{ following: 0, unfollowed: 0 }]);
    // Same objects as a fresh database, and a second run changes nothing.
    const names = (database: Database) => schema(database).map((item) => `${item.type}:${item.name}`);
    const fresh = migrated(173);
    expect(names(db)).toEqual(names(fresh));
    const settled = schema(db);
    db.transaction(() => messagesReachMigration.up(db))();
    expect(schema(db)).toEqual(settled);
    expect((db.query("SELECT COUNT(*) AS n FROM message_fts").get() as { n: number }).n).toBe(2);
    fresh.close();
    db.close();
  }, 30_000);

  test("index writes are rowid lookups: a post, edit and delete, and a 1,000-message purge, stay cheap at 20,000 messages", () => {
    const db = migrated(173);
    seed(db);
    const words = ["alpha", "beta", "gamma", "delta", "apple", "about", "able", "account", "action", "zeta"];
    db.transaction(() => {
      const insert = db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, 'user', ?, ?, ?, ?)");
      const index = db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)");
      db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'bulk', ?, ?, ?)").run(uuid(11), uuid(1), at, at);
      for (let n = 0; n < 20_000; n += 1) {
        const text = Array.from({ length: 12 }, (_, j) => words[(n * 7 + j * 3) % words.length]).join(" ");
        const seq = 100 + n;
        insert.run(uuid(1000 + n), seq, n < 1_000 ? uuid(11) : uuid(10), uuid(1), text, text, at);
        index.run(seq, text);
      }
    })();
    const write = () => db.transaction(() => {
      // The service's statements (server/messages/search.ts): delete by rowid, insert by rowid.
      db.query("DELETE FROM message_fts WHERE rowid = ?").run(5_000);
      db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)").run(5_000, "edited text");
      db.query("DELETE FROM message_fts WHERE rowid = ?").run(6_000);
    })();
    const best = Math.min(...[0, 1, 2].map(() => cpuMs(write)));
    // The old message_id shape scanned the index on each delete (~4 ms here per delete; 19 ms at 100k).
    expect(best).toBeLessThan(2);
    const purge = cpuMs(() => db.transaction(() => db.query("DELETE FROM messages WHERE channel_id = ?").run(uuid(11)))());
    // The old shape: ~1,000 full scans (18.5 s at 100k messages). Now well under a second even on a busy host.
    expect(purge).toBeLessThan(600);
    expect((db.query("SELECT COUNT(*) AS n FROM message_fts").get() as { n: number }).n).toBe(20_000 - 1 - 1_000);
    db.close();
  }, HEAVY_TEST_TIMEOUT_MS);

  test("a fresh database gets the same shape", () => {
    const fresh = migrated(174);
    const upgraded = migrated(172);
    seed(upgraded);
    db_up(upgraded);
    const names = (db: Database) => schema(db).map((item) => `${item.type}:${item.name}`);
    expect(names(fresh)).toEqual(names(upgraded));
    fresh.close();
    upgraded.close();
  }, 30_000);
});

function db_up(db: Database) {
  db.transaction(() => messagesReachMigration.up(db))();
  db.transaction(() => reactionsEmojiKeysMigration.up(db))();
}
