import { db, type NoteRow } from "./db";
import { AUDIENCE_ALL_USERS, ROLES, can } from "./team/roles";
import { groupGrantExists } from "./access/groups";
import { atLeast, audienceLevel, levelListSql, levelsFrom, type ItemLevel } from "./access/levels";
import { canWriteContent } from "./team/userRole";

/** The Team roles that write content (`content.write`): an `edit` share counts only for them. */
const WRITER_ROLES = ROLES.filter((role) => can(role, "content.write")).map((role) => `'${role}'`).join(",");
const EDIT_LEVELS = levelListSql(levelsFrom("edit"));

/**
 * Whether `$userId` may write note `n`'s draft, in SQL: the same answer as `editableNote` (the
 * check PUT /api/notes/:id/draft makes): the owner, or a live account whose role writes content
 * holding `edit` through the note's own `selected` shares and groups or, when it inherits, its
 * folder's (`all_users` never gives more than comment). tests/noteDraftTitlePrivacy.test.ts
 * compares the two for every actor.
 */
export const editableNotePredicate = `(
  n.owner_id = $userId OR (EXISTS (SELECT 1 FROM users ew WHERE ew.id = $userId AND ew.disabled_at IS NULL AND ew.role IN (${WRITER_ROLES})) AND (
    (n.sharing_override = 1 AND n.visibility = 'selected' AND (EXISTS (
      SELECT 1 FROM note_shares es WHERE es.note_id = n.id AND es.user_id = $userId AND es.level IN (${EDIT_LEVELS})
    ) OR ${groupGrantExists("note", "n.id", "$userId", levelsFrom("edit"))}))
    OR (n.sharing_override = 0 AND EXISTS (SELECT 1 FROM folders ef WHERE ef.id = n.folder_id AND ef.visibility = 'selected' AND (EXISTS (
      SELECT 1 FROM folder_shares efs WHERE efs.folder_id = ef.id AND efs.user_id = $userId AND efs.level IN (${EDIT_LEVELS})
    ) OR ${groupGrantExists("folder", "ef.id", "$userId", levelsFrom("edit"))})))
  ))
)`;

/**
 * D1764: whether note `idSql` was never published and `$userId` may not edit it, so it does not exist
 * for them. Grant listings and counts about `$userId` (My access, the member and group pages) leave
 * such a note out, as `readableNotePredicate` does.
 */
export const hiddenUnpublishedNoteSql = (idSql: string) =>
  `EXISTS (SELECT 1 FROM notes n WHERE n.id = ${idSql} AND n.current_version = 0 AND NOT ${editableNotePredicate})`;

/** The published version's `column` of note `n` (UNIQUE(note_id, version_number) makes it one index probe). */
const publishedVersionColumn = (column: "title" | "created_at") =>
  `(SELECT pv.${column} FROM note_versions pv WHERE pv.note_id = n.id AND pv.version_number = n.current_version)`;

/**
 * D1764: the title of note `n` as `$userId` may see it. People who may edit it see the live title
 * (the draft's, `notes.title`); everyone else sees the published version's, so a draft's title never
 * reaches a reader. Use it wherever a note is listed, named, or sorted for a caller.
 */
export const callerNoteTitleSql = `(CASE WHEN ${editableNotePredicate} THEN n.title ELSE COALESCE(${publishedVersionColumn("title")}, '') END)`;

/**
 * D1764: the "updated" time of note `n` as `$userId` may see it: `notes.updated_at` (moved by every
 * draft save) for editors, the published version's time for everyone else. Readers' lists sort by it.
 */
export const callerNoteUpdatedAtSql = `(CASE WHEN ${editableNotePredicate} THEN n.updated_at ELSE COALESCE(${publishedVersionColumn("created_at")}, n.created_at) END)`;

/**
 * Whether `$userId` may read note `n` (binned or not; callers add
 * `n.deleted_at IS NULL`): the owner; a note-level override (all users, or
 * selected with a share row); or, when inheriting, the immediate folder's
 * visibility and shares. Shared by readableNote and the search API.
 *
 * D1764: a note with no published version does not exist for anyone who may not edit it: it is
 * left out of every list, search, and count, and opening it is the same 404 as a note they cannot
 * see. The editable check runs only for never-published notes.
 */
export const readableNotePredicate = `(
  (n.current_version > 0 OR ${editableNotePredicate}) AND (
  n.owner_id = $userId OR (n.sharing_override = 1 AND (
    (n.visibility = 'all_users' AND ${AUDIENCE_ALL_USERS}) OR (n.visibility = 'selected' AND (EXISTS (
      SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = $userId
    ) OR ${groupGrantExists("note", "n.id")}))
  )) OR (n.sharing_override = 0 AND EXISTS (
    SELECT 1 FROM folders f WHERE f.id = n.folder_id AND (
      (f.visibility = 'all_users' AND ${AUDIENCE_ALL_USERS}) OR (f.visibility = 'selected' AND (EXISTS (
        SELECT 1 FROM folder_shares fs WHERE fs.folder_id = f.id AND fs.user_id = $userId
      ) OR ${groupGrantExists("folder", "f.id")}))
    )
  ))
))`;

/**
 * `n.folder_id` as `$userId` may see it (`f` is the note's folder, LEFT JOINed): the owner always,
 * a recipient only when the folder itself is visible to them. Shared by GET /api/notes and search.
 */
export const visibleNoteFolderIdExpression = `CASE WHEN n.owner_id = $userId OR (n.sharing_override = 0 AND (
  (f.visibility = 'all_users' AND ${AUDIENCE_ALL_USERS}) OR EXISTS (SELECT 1 FROM folder_shares fs WHERE fs.folder_id = f.id AND fs.user_id = $userId)
    OR (f.visibility = 'selected' AND ${groupGrantExists("folder", "f.id")})
)) THEN n.folder_id ELSE NULL END`;

const readableSql = `SELECT n.* FROM notes n WHERE n.id = $noteId AND n.deleted_at IS NULL AND ${readableNotePredicate}`;

const readableRow = (noteId: string, userId: string) => db.query(readableSql).get({ noteId, userId }) as NoteRow | null;

/** `editableNote`'s check on a row already read: the owner, or `edit` with a Team role that writes content. */
const mayEditRow = (note: NoteRow, userId: string) => note.owner_id === userId || (atLeast(noteLevel(note, userId), "edit") && canWriteContent(userId));

const publishedMetaQuery = db.query("SELECT title, created_at FROM note_versions WHERE note_id = ? AND version_number = ?");

/**
 * D1764: `note` as someone who may not edit it sees it: the published version's title and time, and
 * no trace of a draft (revision, checksum, writing key), so no surface that names or spreads the row
 * can tell a reader what an unpublished draft is called, when it was saved, or that it exists.
 */
function asReaderSees(note: NoteRow): NoteRow {
  const published = publishedMetaQuery.get(note.id, note.current_version) as { title: string; created_at: string } | null;
  return { ...note, title: published?.title ?? "", updated_at: published?.created_at ?? note.created_at, draft_revision: null, draft_checksum: null, draft_mcp_key_id: null };
}

/**
 * A live note `userId` may read, as they may see it: editors and the owner get the row as it is;
 * everyone else gets the published title and time and no draft fields (D1764). A never-published
 * note is null for anyone who may not edit it, like a note they cannot see at all.
 */
export function readableNote(noteId: string, userId: string) {
  const note = readableRow(noteId, userId);
  return note && !mayEditRow(note, userId) ? asReaderSees(note) : note;
}

/**
 * Folders `userId` can see, as GET /api/folders returns them: their own, and
 * folders shared with them directly or with all users. `parent_id` is only
 * shown to the owner.
 */
export function listReadableFolders(userId: string) {
  return db.query(`
    SELECT f.id, CASE WHEN f.owner_id = $userId THEN f.parent_id ELSE NULL END AS parent_id,
           f.name, f.is_default, f.visibility, f.created_at, f.updated_at,
           f.owner_id, u.display_name AS owner_name, f.system_kind,
           CASE WHEN f.owner_id = $userId THEN 1 ELSE 0 END AS is_owner
    FROM folders f JOIN users u ON u.id = f.owner_id
    WHERE f.owner_id = $userId OR (f.visibility = 'all_users' AND ${AUDIENCE_ALL_USERS}) OR (
      f.visibility = 'selected' AND (EXISTS (
        SELECT 1 FROM folder_shares fs WHERE fs.folder_id = f.id AND fs.user_id = $userId
      ) OR ${groupGrantExists("folder", "f.id")})
    )
    ORDER BY is_owner DESC, f.is_default DESC, f.system_kind IS NOT NULL, f.name COLLATE NOCASE
  `).all({ userId }) as Array<{
    id: string; parent_id: string | null; name: string; is_default: number; visibility: string;
    /** "attachments" for the person's Attachments folder (046, D391); null for every ordinary folder. */
    system_kind: string | null;
    created_at: string; updated_at: string; owner_id: string; owner_name: string; is_owner: 0 | 1;
  }>;
}

type FolderAudienceRow = { id: string; owner_id: string; visibility: "private" | "selected" | "all_users"; share_role: string | null };

/** The `all_users` level a row's `share_role` gives (migration 165, D1435): `comment` or `view`. */
const shareRoleLevel = (shareRole: string | null | undefined): "view" | "comment" => shareRole === "comment" ? "comment" : "view";

/** The caller's level on a folder (§D.3): owner, or view/comment/edit through its shares, groups, and audience, role-capped. */
export function folderLevel(folderId: string, userId: string): ItemLevel {
  const folder = db.query("SELECT id, owner_id, visibility, share_role FROM folders WHERE id = ?").get(folderId) as FolderAudienceRow | null;
  if (!folder) return "none";
  return audienceLevel({ kind: "folder", id: folder.id, ownerId: folder.owner_id, visibility: folder.visibility, audienceLevel: shareRoleLevel(folder.share_role), memberTable: "folder_shares", memberColumn: "folder_id" }, userId);
}

/**
 * The caller's level on a note (§D.3, D274): the owner; for a note-level override its own shares and
 * groups; otherwise its immediate folder's (no cascade, D271). `all_users` reads, or comments when the
 * row's `share_role` says so (D1435). A `comment` level reads what a viewer reads and comments, nothing
 * more; an `edit` level writes the draft and publishes; only the owner shares, moves, restores
 * versions, or deletes.
 */
export function noteLevel(note: Pick<NoteRow, "id" | "owner_id" | "folder_id" | "visibility" | "sharing_override" | "deleted_at" | "share_role">, userId: string): ItemLevel {
  if (note.deleted_at) return "none";
  if (note.owner_id === userId) return audienceLevel({ kind: "note", id: note.id, ownerId: note.owner_id, visibility: "private", audienceLevel: "view", memberTable: "note_shares", memberColumn: "note_id" }, userId);
  if (note.sharing_override) {
    // A row read without the column reads it here, so the audience level is never guessed.
    const shareRole = note.share_role !== undefined ? note.share_role : (db.query("SELECT share_role FROM notes WHERE id = ?").get(note.id) as { share_role: string } | null)?.share_role;
    return audienceLevel({ kind: "note", id: note.id, ownerId: note.owner_id, visibility: note.visibility as FolderAudienceRow["visibility"], audienceLevel: shareRoleLevel(shareRole), memberTable: "note_shares", memberColumn: "note_id" }, userId);
  }
  return note.folder_id ? folderLevel(note.folder_id, userId) : "none";
}

/**
 * A live note `userId` may write (D274): the owner, or someone at `edit` through the note's or its
 * folder's shares or groups, while their Team role writes content. Editors write the draft and
 * publish; sharing, moving, discarding, restoring versions, and deleting stay `ownedNote`.
 */
export function editableNote(noteId: string, userId: string) {
  const note = readableRow(noteId, userId);
  return note && mayEditRow(note, userId) ? note : null;
}

export function ownedNote(noteId: string, userId: string) {
  return db.query("SELECT * FROM notes WHERE id = ? AND owner_id = ? AND deleted_at IS NULL").get(noteId, userId) as NoteRow | null;
}
