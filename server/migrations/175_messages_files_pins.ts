import type { Migration } from "./types";
import { addColumn } from "./types";

/**
 * Messages, wave MSG-C (docs/plan/MESSAGES.md §8, D1553–D1560): files, pins, forwards, per-member
 * settings, and what makes search operators cheap. Additive only: 172–174 are released and frozen.
 *
 * - `message_files`: one row per file on a message (D1553), mirroring the message's `attachment_links`
 *   rows (host kind `message`, the link table stays the access source, server/attachments/hosts.ts)
 *   with what the link table does not hold: the image's width and height, read from the stored bytes
 *   when it was attached. A trigger drops the row when its link goes by any path (the uploader removing
 *   it from Files, a purge), so the two never disagree; FKs drop it with its message or document.
 * - Triggers on `messages`: a deleted message takes its attachment links and their Undo records with
 *   it (as 046 and 049 do for the other hosts); pins and files go by FK cascade.
 * - `message_pins` (D1555): who pinned which message of a conversation, newest first per conversation.
 * - `messages.forward_json` (D1554): a forward's snapshot (author name and kind, time, text, Markdown,
 *   blocks, the source's kind and, for a public channel, its name, the files that did not travel),
 *   at most 256 KiB, never changed after the post; wiped with the message's content on delete.
 * - `messages.has_link`: whether the text holds a web link (D1560 `has:link`), set on post and edit;
 *   existing rows are backfilled here.
 * - `channel_members.starred` (D1558) and `channel_members.opened_seq`: the sequence value when the
 *   member last opened or re-opened a DM (D1562: a just-opened empty DM keeps its place after reload).
 * - `messages_channel_seq` and `messages_author_seq`: keyset windows over one conversation's or one
 *   author's messages, replies included, for operator-only searches (D1560 under D1547's bound).
 *
 * Needs 046, 049, 172, 173. Transactional and filesystem-free; re-running changes nothing.
 */
export const messagesFilesPinsMigration: Migration = {
  id: 175,
  name: "messages_files_pins",
  up(db) {
    addColumn(db, "messages", "forward_json", "TEXT CHECK (forward_json IS NULL OR (json_valid(forward_json) AND json_type(forward_json) = 'object' AND length(CAST(forward_json AS BLOB)) <= 262144))");
    const hadLink = (db.query("SELECT name FROM pragma_table_info('messages')").all() as Array<{ name: string }>).some((column) => column.name === "has_link");
    addColumn(db, "messages", "has_link", "INTEGER NOT NULL DEFAULT 0 CHECK (has_link IN (0,1))");
    addColumn(db, "channel_members", "starred", "INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0,1))");
    addColumn(db, "channel_members", "opened_seq", "INTEGER NOT NULL DEFAULT 0 CHECK (opened_seq >= 0)");
    db.exec(`
      CREATE TABLE IF NOT EXISTS message_files (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 99),
        width INTEGER CHECK (width IS NULL OR width BETWEEN 1 AND 50000),
        height INTEGER CHECK (height IS NULL OR height BETWEEN 1 AND 50000),
        PRIMARY KEY (message_id, document_id),
        CHECK ((width IS NULL) = (height IS NULL))
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS message_files_document ON message_files(document_id);

      CREATE TABLE IF NOT EXISTS message_pins (
        channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        pinned_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL CHECK (length(created_at) <= 40),
        PRIMARY KEY (channel_id, message_id)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS message_pins_message ON message_pins(message_id);
      CREATE INDEX IF NOT EXISTS message_pins_recent ON message_pins(channel_id, created_at);

      CREATE INDEX IF NOT EXISTS messages_channel_seq ON messages(channel_id, seq);
      CREATE INDEX IF NOT EXISTS messages_author_seq ON messages(author_user_id, seq) WHERE author_user_id IS NOT NULL;
    `);
    // The link triggers need 046's and 049's tables (always there in a real database; some migration
    // tests run the list with those two skipped).
    const has = (table: string) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null;
    if (has("attachment_links") && has("attachment_undo_records")) {
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS message_files_unlinked AFTER DELETE ON attachment_links
          WHEN OLD.host_kind = 'message'
          BEGIN DELETE FROM message_files WHERE message_id = OLD.host_id AND document_id = OLD.document_id; END;
        CREATE TRIGGER IF NOT EXISTS messages_attachment_links_ad AFTER DELETE ON messages
        BEGIN
          DELETE FROM attachment_links WHERE host_kind = 'message' AND host_id = OLD.id;
          DELETE FROM attachment_undo_records WHERE host_kind = 'message' AND host_id = lower(OLD.id);
        END;
      `);
    }
    // has:link for the messages already written (once: a re-run finds the column and skips this).
    if (!hadLink) db.exec("UPDATE messages SET has_link = 1 WHERE deleted_at IS NULL AND (instr(lower(body_md), 'http://') > 0 OR instr(lower(body_md), 'https://') > 0 OR instr(lower(text_fallback), 'https://') > 0 OR instr(lower(text_fallback), 'http://') > 0)");
  }
};
