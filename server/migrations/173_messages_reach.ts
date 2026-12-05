import type { Migration } from "./types";
import { addColumn } from "./types";

/**
 * Messages, wave MSG-B (docs/plan/MESSAGES.md §7.8, D1537–D1541): what makes Messages a place people
 * are reached in.
 *
 * - `channels.dm_key`: the sorted member ids of a DM or group DM (`a,b,c`), unique, so one set of
 *   people has one conversation (D1537). Null for channels. 172 already lets DMs have no name.
 * - `channel_members.hidden`: "Close conversation" hides a DM from that person's own list until the
 *   next message (D1537).
 * - `message_mentions`: who a message mentions, members only (D1538): `user` for `@[Name](user:<id>)`,
 *   `channel` for an allowed `@channel`. Read positions stay in `channel_members` and `thread_follows`.
 * - `thread_follows`: who follows a thread and their own read position in it (D1540, T768). Reading a
 *   thread one does not follow keeps a row too (`following = 0`), so mentions in it stop counting;
 *   `unfollowed` marks an explicit unfollow: a later mention does not follow again (it does after a
 *   mere read).
 * - `message_fts`: FTS5 over each live message's plain-text fallback (D1541), written by the service in
 *   the message's own transaction; a trigger drops a row with its message; existing messages are
 *   backfilled here. A row's rowid is its message's integer `seq` (unique, never reused), so every
 *   delete, re-index and join is a rowid lookup, never a scan of the whole index.
 *
 * An early build of this migration (never released, but run on some development and QA databases)
 * keyed the index on an UNINDEXED `message_id` column, which made each delete scan the whole table.
 * When that shape is found, its table and trigger are dropped and rebuilt here and every live message
 * is indexed again. NOTE: such a database already lists 173 as applied, so the runner does not call
 * this again by itself: delete its `schema_migrations` row for 173 (or rebuild the database) and
 * restart; this migration is safe to re-run.
 *
 * Needs 172. Transactional and filesystem-free; re-running changes nothing.
 */
export const messagesReachMigration: Migration = {
  id: 173,
  name: "messages_reach",
  up(db) {
    addColumn(db, "channels", "dm_key", "TEXT CHECK (dm_key IS NULL OR (length(dm_key) BETWEEN 36 AND 332 AND dm_key NOT GLOB '*[^0-9a-f,-]*'))");
    addColumn(db, "channel_members", "hidden", "INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1))");
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS channels_dm_key ON channels(dm_key) WHERE dm_key IS NOT NULL;

      CREATE TABLE IF NOT EXISTS message_mentions (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('user','channel')),
        PRIMARY KEY (message_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS message_mentions_user ON message_mentions(user_id, message_id);

      CREATE TABLE IF NOT EXISTS thread_follows (
        root_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        following INTEGER NOT NULL DEFAULT 1 CHECK (following IN (0,1)),
        unfollowed INTEGER NOT NULL DEFAULT 0 CHECK (unfollowed IN (0,1)),
        last_read_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
        PRIMARY KEY (root_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS thread_follows_user ON thread_follows(user_id, following, root_id);
    `);
    // Databases that ran the early build of this migration lack it (see above).
    addColumn(db, "thread_follows", "unfollowed", "INTEGER NOT NULL DEFAULT 0 CHECK (unfollowed IN (0,1))");
    // The early shape (a `message_id` column): drop it and its trigger; rebuilt below.
    const ftsColumns = (db.query("SELECT name FROM pragma_table_info('message_fts')").all() as Array<{ name: string }>).map((column) => column.name);
    if (ftsColumns.includes("message_id")) db.exec("DROP TRIGGER IF EXISTS message_fts_purge; DROP TABLE message_fts;");
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
      CREATE TRIGGER IF NOT EXISTS message_fts_purge AFTER DELETE ON messages
      BEGIN
        DELETE FROM message_fts WHERE rowid = OLD.seq;
      END;
    `);
    // Backfill: every live user message not indexed yet, rowid = seq (a re-run adds nothing).
    db.exec(`INSERT INTO message_fts (rowid, body)
      SELECT m.seq, m.text_fallback FROM messages m
      WHERE m.deleted_at IS NULL AND m.author_kind = 'user' AND m.text_fallback <> ''
        AND NOT EXISTS (SELECT 1 FROM message_fts f WHERE f.rowid = m.seq)`);
  }
};
