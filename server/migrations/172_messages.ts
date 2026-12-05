import type { Migration } from "./types";
import { shortIdSql } from "./083_short_ids";

/**
 * Messages, wave MSG-A (docs/plan/MESSAGES.md §5.2, D1501, D1509, D1511, D1522): channels, their
 * members, messages ordered by one global sequence, and the ids-only event log the stream and the
 * agents' feed read.
 *
 * - `channels`: a friendly short id, the `kind` CHECK with all four kinds (DMs land in MSG-B; a CHECK
 *   cannot be widened without a rebuild), a name unique among live channels (`[a-z0-9_-]`, 1–80; DMs
 *   have none), a topic, the last timeline sequence, a revision for compare-and-swap renames, and the
 *   Bin columns (archive and delete arrive in MSG-C, D1520, without a rebuild).
 * - `channel_members`: membership is the access predicate (no `item_members`, D1501) and holds each
 *   member's own state: role, read position (never sent to anyone else, T768), notify level, mute.
 * - `message_seq`: one row, the global sequence; bumped inside each write transaction.
 * - `messages`: one row per message or reply (one level of threads, D1510). People's Markdown and keys'
 *   text in `body_md`, keys' `nook.blocks/v1` in `blocks_json`, the plain projection in `text_fallback`.
 *   `via_key_id` marks a post made through a key (server-derived, T765). `(author_user_id, client_id)` is
 *   unique so a retried send returns the stored message (D1522). A delete wipes the content and keeps a
 *   tombstone only while it has replies (D1511, T769).
 * - `message_events`: ids only (no text), swept after 7 days (D1505, D1507).
 * - Triggers remove a message's reactions, links, and key grants with it.
 *
 * Needs 001, 022 (reactions), 039 (api_key_grants already accepts `messages` and `channel`), 083, 086.
 * Transactional and filesystem-free; re-running changes nothing.
 */
const SHORT_ID = `short_id TEXT NOT NULL DEFAULT (${shortIdSql}) CHECK (length(short_id) = 10 AND short_id GLOB '[0-9]*' AND short_id NOT GLOB '*[^0-9a-z]*')`;
const BIN = `deleted_at TEXT, deleted_by TEXT REFERENCES users(id) ON DELETE SET NULL, purge_after TEXT, purge_started_at TEXT,
        CHECK ((deleted_at IS NULL) = (purge_after IS NULL))`;
const UUID = (column: string) => `CHECK (${column} IS NULL OR length(${column}) = 36)`;

export const messagesMigration: Migration = {
  id: 172,
  name: "messages",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        ${SHORT_ID},
        kind TEXT NOT NULL CHECK (kind IN ('public','private','dm','group_dm')),
        name TEXT CHECK (name IS NULL OR (length(name) BETWEEN 1 AND 80 AND name NOT GLOB '*[^a-z0-9_-]*')),
        topic TEXT NOT NULL DEFAULT '' CHECK (length(topic) <= 250),
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        archived_at TEXT CHECK (archived_at IS NULL OR length(archived_at) <= 40),
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        updated_at TEXT NOT NULL CHECK (length(updated_at) <= 40),
        ${BIN},
        CHECK (kind IN ('dm','group_dm') OR name IS NOT NULL)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS channels_short_id ON channels(short_id);
      CREATE UNIQUE INDEX IF NOT EXISTS channels_live_name ON channels(name) WHERE deleted_at IS NULL AND name IS NOT NULL;
      CREATE INDEX IF NOT EXISTS channels_browse ON channels(kind, deleted_at, name);
      CREATE INDEX IF NOT EXISTS channels_purge ON channels(purge_after) WHERE deleted_at IS NOT NULL;

      CREATE TABLE IF NOT EXISTS channel_members (
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','manager','member')),
        last_read_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_read_seq >= 0),
        notify TEXT NOT NULL DEFAULT 'default' CHECK (notify IN ('default','all','mentions','none')),
        muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0,1)),
        added_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        joined_at TEXT NOT NULL CHECK (length(joined_at) <= 40),
        PRIMARY KEY (channel_id, user_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS channel_members_user ON channel_members(user_id, channel_id);

      CREATE TABLE IF NOT EXISTS message_seq (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        value INTEGER NOT NULL CHECK (value >= 0)
      ) STRICT;
      INSERT OR IGNORE INTO message_seq (id, value) VALUES (1, 0);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY CHECK (length(id) = 36),
        seq INTEGER NOT NULL UNIQUE CHECK (seq >= 1),
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        thread_root_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        broadcast INTEGER NOT NULL DEFAULT 0 CHECK (broadcast IN (0,1)),
        author_kind TEXT NOT NULL CHECK (author_kind IN ('user','system')),
        author_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        via_key_id TEXT ${UUID("via_key_id")},
        client_id TEXT CHECK (client_id IS NULL OR (length(client_id) BETWEEN 1 AND 64 AND client_id NOT GLOB '*[^A-Za-z0-9_:.-]*')),
        body_md TEXT NOT NULL DEFAULT '' CHECK (length(body_md) <= 40000),
        blocks_json TEXT CHECK (blocks_json IS NULL OR (json_valid(blocks_json) AND json_type(blocks_json) = 'array' AND length(CAST(blocks_json AS BLOB)) <= 65536)),
        text_fallback TEXT NOT NULL DEFAULT '' CHECK (length(text_fallback) <= 110000),
        system_json TEXT CHECK (system_json IS NULL OR (json_valid(system_json) AND json_type(system_json) = 'object' AND length(system_json) <= 4096)),
        reply_count INTEGER NOT NULL DEFAULT 0 CHECK (reply_count >= 0),
        last_reply_at TEXT CHECK (last_reply_at IS NULL OR length(last_reply_at) <= 40),
        reply_user_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reply_user_ids) AND json_type(reply_user_ids) = 'array' AND length(reply_user_ids) <= 512),
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        edited_at TEXT CHECK (edited_at IS NULL OR length(edited_at) <= 40),
        deleted_at TEXT CHECK (deleted_at IS NULL OR length(deleted_at) <= 40),
        CHECK (author_kind = 'user' OR (system_json IS NOT NULL AND via_key_id IS NULL AND client_id IS NULL)),
        CHECK (thread_root_id IS NOT NULL OR broadcast = 0),
        CHECK (deleted_at IS NULL OR (body_md = '' AND blocks_json IS NULL AND text_fallback = ''))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS messages_client_id ON messages(author_user_id, client_id) WHERE client_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS messages_timeline ON messages(channel_id, seq) WHERE thread_root_id IS NULL OR broadcast = 1;
      CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_root_id, seq) WHERE thread_root_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS messages_author ON messages(author_user_id) WHERE author_user_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS message_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('message.created','message.updated','message.deleted','thread.updated','reaction.changed','channel.created','channel.updated','member.changed','read.updated')),
        message_id TEXT ${UUID("message_id")},
        actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        target_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        CHECK (type NOT IN ('member.changed','read.updated') OR target_user_id IS NOT NULL)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS message_events_channel ON message_events(channel_id, id);
      CREATE INDEX IF NOT EXISTS message_events_target ON message_events(target_user_id, id) WHERE target_user_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS message_events_created ON message_events(created_at);

      CREATE TRIGGER IF NOT EXISTS messages_purge AFTER DELETE ON messages
      BEGIN
        DELETE FROM reactions WHERE target_kind = 'message' AND target_id = OLD.id;
        DELETE FROM work_links WHERE (a_kind = 'message' AND a_id = OLD.id) OR (b_kind = 'message' AND b_id = OLD.id);
      END;
      CREATE TRIGGER IF NOT EXISTS channels_purge AFTER DELETE ON channels
      BEGIN
        DELETE FROM api_key_grants WHERE resource_kind = 'channel' AND resource_id = OLD.id;
        DELETE FROM work_links WHERE (a_kind = 'channel' AND a_id = OLD.id) OR (b_kind = 'channel' AND b_id = OLD.id);
      END;
    `);
  }
};
