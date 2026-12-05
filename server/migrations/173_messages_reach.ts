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
 * - `thread_follows`: who follows a thread and their own read position in it (D1540, T768).
 * - `message_fts`: FTS5 over each live message's plain-text fallback (D1541), written by the service in
 *   the message's own transaction; a trigger drops a row with its message; existing messages are
 *   backfilled here.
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
        last_read_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
        PRIMARY KEY (root_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS thread_follows_user ON thread_follows(user_id, following, root_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS message_fts USING fts5(message_id UNINDEXED, body, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
      CREATE TRIGGER IF NOT EXISTS message_fts_purge AFTER DELETE ON messages
      BEGIN
        DELETE FROM message_fts WHERE message_id = OLD.id;
      END;
    `);
    // Backfill: every live user message not indexed yet (a re-run adds nothing).
    db.exec(`INSERT INTO message_fts (message_id, body)
      SELECT m.id, m.text_fallback FROM messages m
      WHERE m.deleted_at IS NULL AND m.author_kind = 'user' AND m.text_fallback <> ''
        AND m.id NOT IN (SELECT message_id FROM message_fts)`);
  }
};
