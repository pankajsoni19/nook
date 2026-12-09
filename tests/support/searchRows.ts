/**
 * Rows for the full-text searches written straight into the database (index rows included), so a
 * test can build hundreds of long texts in a second or two. Each `seed` makes one item owned by
 * `ownerId` whose indexed title is `title` and indexed text is `text`, and returns the id the
 * search reports and the index rowid. Used by tests/searchSnippets.test.ts and
 * tests/searchUnreadableStats.test.ts.
 */
import { db } from "./harness";
import type { FtsTextSource } from "../../server/searchSnippets";

export type Seeded = { id: string; rowid: number };
export type SeedOptions = { binned?: boolean; time?: string };
/** A search as a test sees it: ids in order, the previews as stored (marked with \u0002/\u0003, or plain), and truncated. */
export type Found = { ids: string[]; previews: string[]; titles: string[]; truncated: boolean };
export type SearchKind = {
  name: string;
  source: FtsTextSource;
  /** The longest text the index can hold for one item (the cap where it is written), in characters. */
  cap: number;
  /** Marked (segments) or plain previews, and the words a preview has. */
  style: { tokens: number; marked: boolean };
  /** The FTS5 query the search sends for `q`. */
  query: (q: string) => string;
  seed: (ownerId: string, title: string, text: string, options?: SeedOptions) => Seeded;
  search: (userId: string, q: string, limit: number) => Found | Promise<Found>;
  /** False for a search that reports no `truncated` (`search_crm`). */
  truncates?: false;
  /** What the hit shows for a raw preview (the module's own wrapping: trim, a prefix, a fallback). */
  shown: (preview: string, title: string) => string;
};

const uid = () => crypto.randomUUID();
let serial = 0;
const sha = () => (++serial).toString(16).padStart(64, "0");
const binnedColumns = (options?: SeedOptions) => (options?.binned ? { deleted: new Date().toISOString(), purge: new Date(Date.now() + 86_400_000).toISOString() } : { deleted: null, purge: null });
const stamp = (options?: SeedOptions) => options?.time ?? new Date().toISOString();

export function seedNote(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const id = uid();
  const time = stamp(options);
  const { deleted, purge } = binnedColumns(options);
  db.query("INSERT INTO notes (id, owner_id, title, visibility, current_version, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, ?, 'private', 1, ?, ?, ?, ?)").run(id, ownerId, title, time, time, deleted, purge);
  const checksum = sha();
  db.query("INSERT INTO note_versions (id, note_id, version_number, title, checksum, author_id, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)").run(uid(), id, title, checksum, ownerId, time);
  const rowid = Number(db.query("INSERT INTO note_search_rows (note_id, kind, source_checksum, indexed_at) VALUES (?, 'published', ?, ?)").run(id, checksum, time).lastInsertRowid);
  db.query("INSERT INTO note_fts (rowid, title, body) VALUES (?, ?, ?)").run(rowid, title, text);
  return { id, rowid };
}

function seedDocument(ownerId: string, name: string, options?: SeedOptions) {
  const id = uid();
  const time = stamp(options);
  const { deleted, purge } = binnedColumns(options);
  const digest = sha();
  db.query(`INSERT INTO documents (id, owner_id, folder_id, name, mime_type, preview_kind, size_bytes, sha256, visibility, sharing_override, created_at, updated_at, deleted_at, purge_after)
    VALUES (?, ?, NULL, ?, 'text/plain', 'text', 1000, ?, 'private', 0, ?, ?, ?, ?)`).run(id, ownerId, name, digest, time, time, deleted, purge);
  return { id, digest, time };
}

export function seedFile(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const { id, digest, time } = seedDocument(ownerId, title, options);
  const rowid = Number(db.query("INSERT INTO document_search (document_id, source_sha256, body_state, indexed_at) VALUES (?, ?, 'text', ?)").run(id, digest, time).lastInsertRowid);
  db.query("INSERT INTO document_fts (rowid, title, body) VALUES (?, ?, ?)").run(rowid, title, text);
  return { id, rowid };
}

export function seedWhiteboard(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const { id, digest, time } = seedDocument(ownerId, `${title}.excalidraw`, options);
  db.query("INSERT INTO whiteboards (document_id, object_id, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, uid(), time, time);
  const rowid = Number(db.query("INSERT INTO whiteboard_search (document_id, source_sha256, indexed_at) VALUES (?, ?, ?)").run(id, digest, time).lastInsertRowid);
  db.query("INSERT INTO whiteboard_fts (rowid, title, body) VALUES (?, ?, ?)").run(rowid, title, text);
  return { id, rowid };
}

const collectionsOf = new Map<string, string>();
export function seedCollectionRow(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const time = stamp(options);
  let collection = collectionsOf.get(ownerId);
  if (!collection) {
    collection = uid();
    db.query("INSERT INTO collections (id, owner_id, name, schema_json, created_at, updated_at) VALUES (?, ?, 'Search rows', '{\"fields\":[]}', ?, ?)").run(collection, ownerId, time, time);
    collectionsOf.set(ownerId, collection);
  }
  const id = uid();
  const { deleted, purge } = binnedColumns(options);
  db.query("INSERT INTO collection_rows (id, collection_id, position, values_json, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, ?, '{}', ?, ?, ?, ?)").run(id, collection, ++serial, time, time, deleted, purge);
  const rowid = Number(db.query("INSERT INTO collection_row_search (row_id, source_revision, schema_version, indexed_at) VALUES (?, 1, 1, ?)").run(id, time).lastInsertRowid);
  db.query("INSERT INTO collection_row_fts (rowid, title, body) VALUES (?, ?, ?)").run(rowid, title, text);
  return { id, rowid };
}

export function seedForm(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const id = uid();
  const time = stamp(options);
  const { deleted, purge } = binnedColumns(options);
  db.query("INSERT INTO forms (id, owner_id, kind, title, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, 'form', ?, ?, ?, ?, ?)").run(id, ownerId, title, time, time, deleted, purge);
  const rowid = Number(db.query("INSERT INTO forms_fts (form_id, title, body) VALUES (?, ?, ?)").run(id, title, text).lastInsertRowid);
  return { id, rowid };
}

export function seedGoal(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded {
  const id = uid();
  const time = stamp(options);
  const { deleted, purge } = binnedColumns(options);
  db.query("INSERT INTO goals (id, owner_id, title, visibility, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, ?, 'private', ?, ?, ?, ?)").run(id, ownerId, title, time, time, deleted, purge);
  const rowid = Number(db.query("INSERT INTO goals_fts (goal_id, title, body) VALUES (?, ?, ?)").run(id, title, text).lastInsertRowid);
  return { id, rowid };
}

const checkinsOf = new Map<string, string>();
export function seedStandupAnswer(ownerId: string, _title: string, text: string, options?: SeedOptions): Seeded {
  const time = stamp(options);
  const key = `${ownerId}:${options?.binned ? "binned" : "live"}`;
  let checkin = checkinsOf.get(key);
  if (!checkin) {
    checkin = uid();
    const { deleted, purge } = binnedColumns(options);
    db.query("INSERT INTO checkins (id, owner_id, name, template, schedule_json, visibility, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, 'Daily zz', 'standup', '{}', 'private', ?, ?, ?, ?)").run(checkin, ownerId, time, time, deleted, purge);
    checkinsOf.set(key, checkin);
  }
  const round = uid();
  const day = new Date(Date.parse("2020-01-01") + ++serial * 86_400_000).toISOString().slice(0, 10);
  db.query("INSERT INTO checkin_rounds (id, checkin_id, round_date, opens_at, closes_at, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(round, checkin, day, time, time, time);
  const id = uid();
  db.query("INSERT INTO responses (id, host_kind, host_id, set_version, subject_kind, subject_id, respondent_kind, respondent_user_id, submitted_at, updated_at) VALUES (?, 'checkin', ?, 1, 'round', ?, 'user', ?, ?, ?)").run(id, checkin, round, ownerId, time, time);
  const rowid = Number(db.query("INSERT INTO checkins_fts (response_id, body) VALUES (?, ?)").run(id, text).lastInsertRowid);
  return { id, rowid };
}

const booksOf = new Map<string, string>();
/** A contact book per owner (or a binned one); the interaction is a note on a contact, as the search shows it. */
export function contactBook(ownerId: string, binned = false) {
  const key = `${ownerId}:${binned ? "binned" : "live"}`;
  let book = booksOf.get(key);
  if (!book) {
    book = uid();
    const time = new Date().toISOString();
    const { deleted, purge } = binnedColumns({ binned });
    db.query("INSERT INTO contact_books (id, owner_id, name, created_at, updated_at, deleted_at, purge_after) VALUES (?, ?, 'Search book', ?, ?, ?, ?)").run(book, ownerId, time, time, deleted, purge);
    booksOf.set(key, book);
  }
  return book;
}
export function seedInteraction(ownerId: string, title: string, text: string, options?: SeedOptions): Seeded & { interaction: string; book: string } {
  const time = stamp(options);
  const book = contactBook(ownerId, options?.binned);
  const contact = uid();
  db.query("INSERT INTO contacts (id, book_id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(contact, book, `Person ${++serial}`, time, time);
  const interaction = uid();
  db.query("INSERT INTO interactions (id, book_id, kind, occurred_at, title, body_md, created_at, updated_at) VALUES (?, ?, 'note', ?, ?, ?, ?, ?)").run(interaction, book, time, title, text, time, time);
  db.query("INSERT INTO interaction_subjects (interaction_id, subject_kind, subject_id) VALUES (?, 'contact', ?)").run(interaction, contact);
  const rowid = (db.query("SELECT id FROM crm_search WHERE kind = 'interaction' AND item_id = ?").get(interaction) as { id: number }).id;
  return { id: contact, rowid, interaction, book };
}
