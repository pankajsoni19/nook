import type { Migration } from "./types";

/**
 * Messages, wave MSG-F (docs/plan/MESSAGES.md §11.3, T806): a message's file names are searchable with
 * its text. 172–178 are released and frozen.
 *
 * `message_fts` (173: one column `body`, rowid = the message's `seq`) gains a second column `files`: the
 * names of the files the message carries now (its `message` attachment links whose document is not in
 * its owner's Bin), separated by spaces. FTS5 cannot add a column, so the index is rebuilt once here:
 * every row's `body` is copied as it is (no text is re-derived) with its message's names, file-only
 * messages (no text, so never indexed) are added, and 173's purge trigger is re-created on the new table.
 *
 * Triggers keep `files` current in the same write, whatever module makes the change: a link added or
 * removed on a message (post, forward, edit, delete), and a linked document renamed, binned or restored
 * in Files. A message deleted (a tombstone) is never re-added: the service drops its row (T775) and the
 * triggers only touch live user messages. Names that did not travel with a forward ("File not shared")
 * are in its snapshot, not in links, so they are never indexed. The index is only ever queried through
 * the readable-channel rule (search.ts), so a name never reaches someone who cannot read the message.
 *
 * Needs 046 (attachment links), 173, 175. Transactional and filesystem-free; re-running changes nothing.
 */

/** The live names of message `id`'s files ('' when none). Frozen with this migration; search.ts has its own copy. */
const NAMES = (id: string) => `COALESCE((SELECT group_concat(fd.name, ' ') FROM attachment_links fl JOIN documents fd ON fd.id = fl.document_id
  WHERE fl.host_kind = 'message' AND fl.host_id = ${id} AND fd.deleted_at IS NULL), '')`;

/** Refreshes the names of message `id` (an expression), adding a row for a file-only message. */
const REFRESH = (id: string) => `
  UPDATE message_fts SET files = ${NAMES(id)} WHERE rowid = (SELECT rm.seq FROM messages rm WHERE rm.id = ${id} AND rm.deleted_at IS NULL AND rm.author_kind = 'user');
  INSERT INTO message_fts (rowid, body, files) SELECT im.seq, '', ${NAMES("im.id")} FROM messages im
    WHERE im.id = ${id} AND im.deleted_at IS NULL AND im.author_kind = 'user' AND NOT EXISTS (SELECT 1 FROM message_fts xf WHERE xf.rowid = im.seq) AND ${NAMES("im.id")} <> '';`;

export const messagesFileNamesSearchMigration: Migration = {
  id: 179,
  name: "messages_file_names_search",
  up(db) {
    const columns = (db.query("SELECT name FROM pragma_table_info('message_fts')").all() as Array<{ name: string }>).map((column) => column.name);
    // The names need 046's links and the documents table (always there in a real database; some
    // migration tests run the list with 046 skipped, as 175 allows): without them names start empty.
    const has = (table: string) => db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== null;
    const links = has("attachment_links") && has("documents");
    if (!columns.includes("files") && !links) {
      db.exec(`
        DROP TRIGGER IF EXISTS message_fts_purge;
        DROP TABLE IF EXISTS message_fts_179;
        CREATE VIRTUAL TABLE message_fts_179 USING fts5(body, files, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
        INSERT INTO message_fts_179 (rowid, body, files) SELECT rowid, body, '' FROM message_fts;
        DROP TABLE message_fts;
        ALTER TABLE message_fts_179 RENAME TO message_fts;
      `);
    } else if (!columns.includes("files")) {
      db.exec(`
        DROP TRIGGER IF EXISTS message_fts_purge;
        DROP TABLE IF EXISTS message_fts_179;
        CREATE VIRTUAL TABLE message_fts_179 USING fts5(body, files, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
        INSERT INTO message_fts_179 (rowid, body, files)
          SELECT f.rowid, f.body, CASE WHEN m.id IS NULL OR m.deleted_at IS NOT NULL THEN '' ELSE ${NAMES("m.id")} END FROM message_fts f LEFT JOIN messages m ON m.seq = f.rowid;
        INSERT INTO message_fts_179 (rowid, body, files)
          SELECT m.seq, '', ${NAMES("m.id")} FROM messages m
          WHERE m.deleted_at IS NULL AND m.author_kind = 'user' AND EXISTS (SELECT 1 FROM attachment_links al WHERE al.host_kind = 'message' AND al.host_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM message_fts_179 x WHERE x.rowid = m.seq) AND ${NAMES("m.id")} <> '';
        DROP TABLE message_fts;
        ALTER TABLE message_fts_179 RENAME TO message_fts;
      `);
    }
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS message_fts_purge AFTER DELETE ON messages
      BEGIN
        DELETE FROM message_fts WHERE rowid = OLD.seq;
      END;
    `);
    if (!links) return;
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS message_fts_files_linked AFTER INSERT ON attachment_links WHEN NEW.host_kind = 'message'
      BEGIN ${REFRESH("NEW.host_id")}
      END;
      CREATE TRIGGER IF NOT EXISTS message_fts_files_unlinked AFTER DELETE ON attachment_links WHEN OLD.host_kind = 'message'
      BEGIN ${REFRESH("OLD.host_id")}
      END;
      CREATE TRIGGER IF NOT EXISTS message_fts_files_document AFTER UPDATE OF name, deleted_at ON documents
        WHEN OLD.name IS NOT NEW.name OR OLD.deleted_at IS NOT NEW.deleted_at
      BEGIN
        UPDATE message_fts SET files = ${NAMES("(SELECT um.id FROM messages um WHERE um.seq = message_fts.rowid)")}
          WHERE rowid IN (SELECT lm.seq FROM attachment_links ll JOIN messages lm ON lm.id = ll.host_id
            WHERE ll.host_kind = 'message' AND ll.document_id = NEW.id AND lm.deleted_at IS NULL AND lm.author_kind = 'user');
        INSERT INTO message_fts (rowid, body, files) SELECT im.seq, '', ${NAMES("im.id")} FROM attachment_links il JOIN messages im ON im.id = il.host_id
          WHERE il.host_kind = 'message' AND il.document_id = NEW.id AND im.deleted_at IS NULL AND im.author_kind = 'user'
            AND NOT EXISTS (SELECT 1 FROM message_fts xf WHERE xf.rowid = im.seq) AND ${NAMES("im.id")} <> '';
      END;
    `);
  }
};
