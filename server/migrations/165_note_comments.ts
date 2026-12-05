import { addColumn, type Migration } from "./types";
import { inListWords, rebuildTable, tableSql, widenInList } from "./rebuild";

/**
 * Threaded comments on notes (docs/plan/NOTE_COMMENTS.md §2, lane NCOMMENTS, D1430–D1439).
 *
 * - `note_comment_threads`: what a note thread needs beyond its root `item_comments` row (an anchor
 *   quote with context, resolved state), keyed by the root comment's id. A root without a row is an
 *   open, unanchored thread.
 * - `note_comment_reads`: one person's "read up to" time per note (the unread badge).
 * - `notes_note_comments_purge`: a purged note takes its generic comments and activity with it (their
 *   reactions and file links go by `item_comments_purge`, thread rows by the cascade).
 * - "Can comment" (D1435): `note_shares.level` and `folder_shares.level` widen to
 *   `('view','comment','edit')` by the 12-step rebuild (rows, indexes, and the `folder_shares_no_system`
 *   trigger kept; the `access_grants_v` view is not rewritten), and `notes.share_role` /
 *   `folders.share_role` hold the level of the "everyone signed in" audience (`view` or `comment`).
 *
 * Needs 001, 002, 029 (share levels), 086 (item_comments, item_activity). Transactional and
 * filesystem-free; re-running changes nothing (IF NOT EXISTS, the widen checks for its word, and
 * addColumn checks for its column).
 */
export const noteCommentsMigration: Migration = {
  id: 165,
  name: "note_comments",
  up(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS note_comment_threads (
        comment_id TEXT PRIMARY KEY REFERENCES item_comments(id) ON DELETE CASCADE,
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        anchor_quote TEXT CHECK (anchor_quote IS NULL OR length(anchor_quote) BETWEEN 1 AND 1000),
        anchor_prefix TEXT NOT NULL DEFAULT '' CHECK (length(anchor_prefix) <= 64),
        anchor_suffix TEXT NOT NULL DEFAULT '' CHECK (length(anchor_suffix) <= 64),
        resolved_at TEXT,
        resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS note_comment_threads_note ON note_comment_threads(note_id);

      CREATE TABLE IF NOT EXISTS note_comment_reads (
        note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        read_at TEXT NOT NULL,
        PRIMARY KEY (note_id, user_id)
      ) STRICT;

      CREATE TRIGGER IF NOT EXISTS notes_note_comments_purge AFTER DELETE ON notes
      BEGIN
        DELETE FROM item_comments WHERE item_kind = 'note' AND item_id = OLD.id;
        DELETE FROM item_activity WHERE item_kind = 'note' AND item_id = OLD.id;
      END;
    `);
    for (const table of ["note_shares", "folder_shares"]) {
      const current = tableSql(db, table);
      if (current && !inListWords(current, "level").includes("comment")) {
        // `view, comment, edit`: the new word goes between the two, as the ladder reads.
        const widened = widenInList(current, "level", ["comment"]).replace("'view','edit','comment'", "'view','comment','edit'");
        rebuildTable(db, table, widened);
      }
    }
    addColumn(db, "notes", "share_role", "TEXT NOT NULL DEFAULT 'view' CHECK (share_role IN ('view','comment'))");
    addColumn(db, "folders", "share_role", "TEXT NOT NULL DEFAULT 'view' CHECK (share_role IN ('view','comment'))");
  }
};
