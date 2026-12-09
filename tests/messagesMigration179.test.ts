import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";

const { registeredMigrations } = await import("../server/migrations");
const { messagesFileNamesSearchMigration } = await import("../server/migrations/179_messages_file_names_search");

/**
 * Migration 179 (docs/plan/MESSAGES.md §11.3, T806): `message_fts` gains `files` (the names of a
 * message's live files), rebuilt once with every body kept and file-only messages added; triggers keep
 * the names current when links or documents change; 173's purge trigger still works; a re-run changes
 * nothing.
 */

const migrated = (upTo: number) => {
  const db = new Database(":memory:", { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  for (const migration of registeredMigrations.filter((item) => item.id <= upTo)) db.transaction(() => migration.up(db))();
  return db;
};
const at = "2026-12-09T00:00:00.000Z";
const uuid = (n: number) => `0190c3d2-7b1e-7000-8000-${String(n).padStart(12, "0")}`;
const hits = (db: Database, q: string) => (db.query("SELECT rowid FROM message_fts WHERE message_fts MATCH ? ORDER BY rowid").all(q) as Array<{ rowid: number }>).map((row) => row.rowid);

function seed(db: Database) {
  db.query("INSERT INTO users (id, email, password_hash, display_name, role, created_at) VALUES (?, 'a@example.test', 'x', 'A', 'member', ?)").run(uuid(1), at);
  db.query("INSERT INTO channels (id, kind, name, created_by, created_at, updated_at) VALUES (?, 'public', 'general', ?, ?, ?)").run(uuid(10), uuid(1), at, at);
  db.query("INSERT INTO folders (id, owner_id, name, created_at, updated_at) VALUES (?, ?, 'F', ?, ?)").run(uuid(40), uuid(1), at, at);
  const doc = (id: number, name: string) => db.query(`INSERT INTO documents (id, owner_id, folder_id, name, mime_type, preview_kind, size_bytes, sha256, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'text/plain', 'text', 3, ?, ?, ?)`).run(uuid(id), uuid(1), uuid(40), name, "0".repeat(64), at, at);
  const message = (id: number, seq: number, text: string) => {
    db.query("INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, text_fallback, created_at) VALUES (?, ?, ?, 'user', ?, ?, ?, ?)").run(uuid(id), seq, uuid(10), uuid(1), text, text, at);
    if (text) db.query("INSERT INTO message_fts (rowid, body) VALUES (?, ?)").run(seq, text);
  };
  doc(30, "q3-budget.xlsx");
  doc(31, "kiwi-notes.txt");
  message(20, 1, "hello team");
  message(21, 2, "");
  message(22, 3, "no files here");
  const link = (message: number, document: number) => db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, position, linked_by, created_at) VALUES ('message', ?, ?, 0, ?, ?)").run(uuid(message), uuid(document), uuid(1), at);
  link(20, 30);
  link(21, 31);
  return { link };
}

describe("migration 179", () => {
  test("is registered right after 178", () => {
    const ids = registeredMigrations.map((item) => item.id);
    expect(ids.slice(ids.indexOf(178), ids.indexOf(178) + 2)).toEqual([178, 179]);
  });

  test("a 178-shaped database upgrades: bodies kept, names added, file-only messages indexed; a re-run changes nothing", () => {
    const db = migrated(178);
    seed(db);
    expect(hits(db, "budget")).toEqual([]);
    db.transaction(() => messagesFileNamesSearchMigration.up(db))();
    expect(db.query("SELECT rowid, body, files FROM message_fts ORDER BY rowid").all()).toEqual([
      { rowid: 1, body: "hello team", files: "q3-budget.xlsx" }, { rowid: 2, body: "", files: "kiwi-notes.txt" }, { rowid: 3, body: "no files here", files: "" }
    ]);
    expect(hits(db, "budget")).toEqual([1]);
    expect(hits(db, "kiwi")).toEqual([2]);
    expect(hits(db, "hello")).toEqual([1]);
    const schema = db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'message_fts_%' ORDER BY type, name").all();
    const rows = db.query("SELECT rowid, body, files FROM message_fts ORDER BY rowid").all();
    db.transaction(() => messagesFileNamesSearchMigration.up(db))();
    expect(db.query("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'message_fts_%' ORDER BY type, name").all()).toEqual(schema);
    expect(db.query("SELECT rowid, body, files FROM message_fts ORDER BY rowid").all()).toEqual(rows);
  });

  test("the triggers: a link added or removed, a document renamed, binned and restored, a message purged", () => {
    const db = migrated(179);
    const { link } = seed(db);
    // seed() wrote bodies directly; the link triggers already added the names.
    expect(hits(db, "budget")).toEqual([1]);
    link(22, 31);
    expect(hits(db, "kiwi")).toEqual([2, 3]);
    db.query("DELETE FROM attachment_links WHERE host_id = ? AND document_id = ?").run(uuid(22), uuid(31));
    expect(hits(db, "kiwi")).toEqual([2]);
    db.query("UPDATE documents SET name = 'q4-forecast.xlsx' WHERE id = ?").run(uuid(30));
    expect(hits(db, "budget")).toEqual([]);
    expect(hits(db, "forecast")).toEqual([1]);
    db.query("UPDATE documents SET deleted_at = ?, purge_after = ? WHERE id = ?").run(at, at, uuid(30));
    expect(hits(db, "forecast")).toEqual([]);
    expect(hits(db, "hello")).toEqual([1]);
    db.query("UPDATE documents SET deleted_at = NULL, purge_after = NULL WHERE id = ?").run(uuid(30));
    expect(hits(db, "forecast")).toEqual([1]);
    // A tombstone is never re-added by a trigger; a purge drops the row.
    db.query("DELETE FROM message_fts WHERE rowid = 2").run();
    db.query("UPDATE messages SET body_md = '', text_fallback = '', deleted_at = ? WHERE id = ?").run(at, uuid(21));
    db.query("UPDATE documents SET name = 'kiwi-2.txt' WHERE id = ?").run(uuid(31));
    expect(hits(db, "kiwi")).toEqual([]);
    db.query("DELETE FROM messages WHERE id = ?").run(uuid(20));
    expect(db.query("SELECT rowid FROM message_fts WHERE rowid = 1").get()).toBeNull();
  });
});
