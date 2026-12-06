import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import "./support/harness";
import { registeredMigrations, runMigrations } from "../server/migrations";

const { readableSinglePredicate, readableSinglePredicateFor } = await import("../server/documentAccess");

/**
 * The single document read predicate on a database migrated only part way (the migration tests): a host
 * whose tables come from a later migration (Messages, 172) is left out, so its links grant nothing there
 * and the other branches still answer; once the tables exist the full predicate grants through it.
 */

const at = "2026-10-01T00:00:00.000Z";
const CHANNEL = "c0000000-0000-4000-8000-000000000001";
const MESSAGE = "m0000000-0000-4000-8000-000000000001";

function databaseThrough(lastId: number) {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  for (const migration of registeredMigrations.filter((item) => item.id <= lastId)) {
    db.transaction(() => {
      migration.up(db);
      db.query("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)").run(migration.id, migration.name, at);
    })();
  }
  const user = db.query("INSERT INTO users (id, email, display_name, password_hash, created_at) VALUES (?, ?, ?, 'x', ?)");
  for (const id of ["owner", "reader"]) user.run(id, `levels-${id}@nook.test`, id, at);
  db.query(`INSERT INTO documents (id, owner_id, folder_id, name, mime_type, preview_kind, size_bytes, sha256, purpose, upload_key, created_at, updated_at)
    VALUES ('doc', 'owner', NULL, 'doc.png', 'image/png', 'image', 10, ?, 'file', ?, ?, ?)`).run("a".repeat(64), crypto.randomUUID(), at, at);
  db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, linked_by, created_at) VALUES ('message', ?, 'doc', 'owner', ?)").run(MESSAGE, at);
  return db;
}

const readers = (db: Database, predicate: string) => {
  const query = db.query(`SELECT d.id FROM documents d WHERE d.id = 'doc' AND ${predicate}`);
  return ["owner", "reader"].filter((userId) => query.get({ userId }) !== null);
};

describe("single document reads by migration level", () => {
  test("without the Messages tables the predicate still answers, and a message link grants nothing", () => {
    const db = databaseThrough(46);
    expect(db.query("SELECT 1 FROM sqlite_master WHERE name = 'messages'").get()).toBeNull();
    const predicate = readableSinglePredicateFor(db);
    expect(predicate).not.toContain("hmsg");
    expect(() => readers(db, readableSinglePredicate)).toThrow(/no such table/);
    expect(readers(db, predicate)).toEqual(["owner"]);
  });

  test("once migrated in the same process, the message host grants through the full predicate", () => {
    const db = databaseThrough(46);
    expect(readableSinglePredicateFor(db)).not.toBe(readableSinglePredicate);
    runMigrations(db);
    expect(readableSinglePredicateFor(db)).toBe(readableSinglePredicate);
    db.exec(`INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES ('${CHANNEL}', 'private', 'levels', 'owner', '${at}', '${at}');
      INSERT INTO channel_members (channel_id, user_id, role, joined_at) VALUES ('${CHANNEL}', 'owner', 'owner', '${at}'), ('${CHANNEL}', 'reader', 'member', '${at}');
      INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, created_at) VALUES ('${MESSAGE}', 1, '${CHANNEL}', 'user', 'owner', 'hi', '${at}');`);
    expect(readers(db, readableSinglePredicateFor(db))).toEqual(["owner", "reader"]);
    // Closed again when the reader leaves the conversation.
    db.exec(`DELETE FROM channel_members WHERE user_id = 'reader'`);
    expect(readers(db, readableSinglePredicateFor(db))).toEqual(["owner"]);
  });
});
