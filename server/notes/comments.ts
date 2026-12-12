import { audit, db, now } from "../db";
import { noteLevel, readableNote } from "../access";
import { atLeast, type ItemLevel } from "../access/levels";
import { canWriteContent } from "../team/userRole";
import { addComment, CommentError, listCommentsOfRoots } from "../activity/comments";
import { gateAnchor, publishedGate, type PublishedGate } from "./publishedAnchors";
import { normalizeAnchor } from "../../shared/noteAnchors";
import { NOTE_THREAD_COMMENTS_MAX, NOTE_THREADS_MAX, type NoteCommentSummary, type NoteCommentThread, type NoteCommentThreadsResponse } from "../../shared/noteComments";
import type { ItemComment } from "../../shared/itemActivity";

/**
 * Threaded comments on notes (docs/plan/NOTE_COMMENTS.md §4–§6, D1430–D1442). A thread is a root
 * `item_comments` row (`item_kind = 'note'`) and its replies, written through `addComment` (mentions,
 * notifications, mail, files, reactions, Undo are the generic ones); its anchor and resolved state live
 * in `note_comment_threads`. Access is computed again on every call, nothing cached (D1438):
 *
 * - reading (list, one thread, summary, mark read): anyone whose note level is not `none`; a missing,
 *   binned, or unreadable note and an unknown thread or another note's thread are the same NOT_FOUND;
 * - writing (start, reply): level `comment` and up and a Team role that writes content, else 403 READ_ONLY;
 * - resolve / reopen: someone who may comment and is the thread's author, at `edit` and up, or the owner
 *   (D1436), else 403 NOT_ALLOWED. Resolving notifies no one; a reply reopens (D1437, in addComment).
 *
 * A thread is always built from its own rows (review H1), so a write answers with its thread however
 * many threads the note has; the list holds the newest threads. A reader who does not see the draft
 * gets an anchor only as far as the published text holds it (review M2, publishedAnchors.ts).
 */

const notFound = () => new CommentError(404, "NOT_FOUND", "Not found");

type NoteAccess = { level: ItemLevel; canComment: boolean; canResolveAny: boolean; ownerId: string; seesDraft: boolean; currentVersion: number };

/**
 * How a thread is shown. `draftHidden`: the caller never sees drafts whatever their level (an MCP or
 * REST key: "Drafts are never shown, not even yours"), so anchors are checked against the published text.
 */
export type ThreadViewOptions = { draftHidden?: boolean };

/** The caller's rights on a live note they can read, or the one NOT_FOUND (D1438). */
export function noteCommentAccess(noteId: string, userId: string): NoteAccess {
  const note = readableNote(noteId, userId);
  const level = note ? noteLevel(note, userId) : "none";
  if (!note || level === "none") throw notFound();
  const writer = canWriteContent(userId);
  return {
    level, ownerId: note.owner_id, canComment: writer && atLeast(level, "comment"), canResolveAny: writer && atLeast(level, "edit"),
    // Who opens the draft in the app (GET /api/notes/:id, D274): the owner, and an editor whose role writes content.
    seesDraft: note.owner_id === userId || (writer && atLeast(level, "edit")),
    currentVersion: note.current_version
  };
}

type ThreadRow = { comment_id: string; anchor_quote: string | null; anchor_prefix: string; anchor_suffix: string; resolved_at: string | null; resolved_by_name: string | null };

function threadRows(rootIds: readonly string[]) {
  const rows = db.query(`SELECT t.comment_id, t.anchor_quote, t.anchor_prefix, t.anchor_suffix, t.resolved_at, u.display_name AS resolved_by_name
    FROM note_comment_threads t LEFT JOIN users u ON u.id = t.resolved_by WHERE t.comment_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rootIds)) as ThreadRow[];
  return new Map(rows.map((row) => [row.comment_id, row]));
}

/** The given threads of the note as `userId` sees them, oldest first; a root that is not shown (unknown, deleted without live replies) is left out. */
async function threadsFor(noteId: string, userId: string, access: NoteAccess, rootIds: readonly string[], options: ThreadViewOptions): Promise<NoteCommentThread[]> {
  const comments = listCommentsOfRoots("note", noteId, userId, rootIds);
  const rows = threadRows(rootIds);
  const replies = new Map<string, ItemComment[]>();
  for (const comment of comments) if (comment.parentId) replies.set(comment.parentId, [...replies.get(comment.parentId) ?? [], comment]);
  // The published text is read once per call, and only when some anchor needs checking (M2).
  const gated = options.draftHidden === true || !access.seesDraft;
  let gate: PublishedGate | undefined;
  if (gated && comments.some((comment) => !comment.parentId && rows.get(comment.id)?.anchor_quote)) gate = await publishedGate(noteId, access.currentVersion);
  const threads: NoteCommentThread[] = [];
  for (const root of comments) {
    if (root.parentId) continue;
    const row = rows.get(root.id);
    const own = replies.get(root.id) ?? [];
    const lastActivityAt = [root, ...own].reduce((latest, comment) => {
      const at = comment.updatedAt > comment.createdAt ? comment.updatedAt : comment.createdAt;
      return at > latest ? at : latest;
    }, root.createdAt);
    const stored = row?.anchor_quote ? { quote: row.anchor_quote, prefix: row.anchor_prefix, suffix: row.anchor_suffix } : null;
    const shown = stored && gated ? gateAnchor(stored, gate ?? null) : { anchor: stored, hidden: false };
    threads.push({
      id: root.id,
      noteId,
      anchor: shown.anchor,
      anchorHidden: shown.hidden,
      resolved: Boolean(row?.resolved_at),
      resolvedAt: row?.resolved_at ?? null,
      resolvedByName: row?.resolved_at ? row.resolved_by_name ?? "Former member" : null,
      canResolve: access.canResolveAny || (access.canComment && root.authorId === userId),
      root,
      replies: own,
      lastActivityAt
    });
  }
  return threads;
}

/**
 * The newest threads that are shown (a live root, or a deleted one with live replies): at most
 * NOTE_THREADS_MAX, whole threads up to NOTE_THREAD_COMMENTS_MAX comments (always at least one).
 */
function newestRootIds(noteId: string): { ids: string[]; truncated: boolean } {
  const candidates = db.query(`SELECT r.id, 1 + (SELECT COUNT(*) FROM item_comments c WHERE c.parent_id = r.id AND c.deleted_at IS NULL) AS size
    FROM item_comments r
    WHERE r.item_kind = 'note' AND r.item_id = ? AND r.parent_id IS NULL
      AND (r.deleted_at IS NULL OR EXISTS (SELECT 1 FROM item_comments c WHERE c.parent_id = r.id AND c.deleted_at IS NULL))
    ORDER BY r.created_at DESC, r.id DESC LIMIT ?`).all(noteId, NOTE_THREADS_MAX + 1) as Array<{ id: string; size: number }>;
  const ids: string[] = [];
  let comments = 0;
  for (const candidate of candidates) {
    if (ids.length >= NOTE_THREADS_MAX || (ids.length > 0 && comments + candidate.size > NOTE_THREAD_COMMENTS_MAX)) return { ids, truncated: true };
    ids.push(candidate.id);
    comments += candidate.size;
  }
  return { ids, truncated: false };
}

export async function listNoteThreads(noteId: string, userId: string, options: ThreadViewOptions = {}): Promise<NoteCommentThreadsResponse> {
  const access = noteCommentAccess(noteId, userId);
  const { ids, truncated } = newestRootIds(noteId);
  return { threads: await threadsFor(noteId, userId, access, ids, options), truncated, canComment: access.canComment, canResolveAny: access.canResolveAny, lastReadAt: readAt(noteId, userId), totals: threadTotals(noteId) };
}

/**
 * The note's shown threads (a live root, or a deleted one with live replies), open and resolved, however
 * many the list holds. Everyone who may read the comments sees the same threads, so the counts are theirs.
 */
function threadTotals(noteId: string) {
  const row = db.query(`SELECT COUNT(*) AS total, COUNT(t.resolved_at) AS resolved FROM item_comments r
    LEFT JOIN note_comment_threads t ON t.comment_id = r.id
    WHERE r.item_kind = 'note' AND r.item_id = ? AND r.parent_id IS NULL
      AND (r.deleted_at IS NULL OR EXISTS (SELECT 1 FROM item_comments c WHERE c.parent_id = r.id AND c.deleted_at IS NULL))`).get(noteId) as { total: number; resolved: number };
  return { open: row.total - row.resolved, resolved: row.resolved };
}

/** One thread, built from its own rows (never from the capped list, review H1). */
export async function getNoteThread(noteId: string, threadId: string, userId: string, options: ThreadViewOptions = {}): Promise<NoteCommentThread> {
  const access = noteCommentAccess(noteId, userId);
  const [thread] = await threadsFor(noteId, userId, access, [threadId.toLowerCase()], options);
  if (!thread) throw notFound();
  return thread;
}

type RootRow = { id: string; author_id: string | null; deleted_at: string | null };

/**
 * A thread of this note that is shown (its root live, or deleted with live replies), or NOT_FOUND:
 * an unknown id, a reply's id, and another note's thread are the same answer (D1438, T739).
 */
function liveThread(noteId: string, threadId: string): RootRow & { lastReplyId: string | null } {
  const root = db.query("SELECT id, author_id, deleted_at FROM item_comments WHERE id = ? AND item_kind = 'note' AND item_id = ? AND parent_id IS NULL")
    .get(threadId.toLowerCase(), noteId) as RootRow | null;
  if (!root) throw notFound();
  const lastReply = db.query("SELECT id FROM item_comments WHERE parent_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1").get(root.id) as { id: string } | null;
  if (root.deleted_at && !lastReply) throw notFound();
  return { ...root, lastReplyId: lastReply?.id ?? null };
}

type WriteInput = { body?: string | null; attachmentIds?: readonly string[]; confirmed?: boolean };

/** Starts a thread, anchored to a quote when `anchor` is given (stored normalized, D1431). */
export function startNoteThread(noteId: string, userId: string, input: WriteInput & { anchor?: { quote: string; prefix?: string | null; suffix?: string | null } | null }, options: ThreadViewOptions = {}): Promise<NoteCommentThread> {
  const access = noteCommentAccess(noteId, userId);
  if (!access.canComment) throw new CommentError(403, "READ_ONLY", "You can read this but not comment on it");
  const anchor = input.anchor ? normalizeAnchor(input.anchor) : null;
  if (input.anchor && !anchor) throw new CommentError(400, "INVALID", "Select some text to comment on");
  const rootId = db.transaction(() => {
    const comment = addComment({ kind: "note", itemId: noteId, authorId: userId, body: input.body ?? null, attachmentIds: input.attachmentIds, confirmed: input.confirmed });
    db.query("INSERT INTO note_comment_threads (comment_id, note_id, anchor_quote, anchor_prefix, anchor_suffix) VALUES (?, ?, ?, ?, ?)")
      .run(comment.id, noteId, anchor?.quote ?? null, anchor?.prefix ?? "", anchor?.suffix ?? "");
    return comment.id;
  })();
  return getNoteThread(noteId, rootId, userId, options);
}

/**
 * Replies in a thread: the owner, the thread's participants (addComment, review L4), and the comment
 * answered hear about it (D1440); a resolved thread reopens (D1437). A thread whose root was deleted
 * takes replies under its latest live reply (addComment joins them to the root).
 */
export function replyToNoteThread(noteId: string, threadId: string, userId: string, input: WriteInput, options: ThreadViewOptions = {}): Promise<NoteCommentThread> {
  const access = noteCommentAccess(noteId, userId);
  const root = liveThread(noteId, threadId);
  if (!access.canComment) throw new CommentError(403, "READ_ONLY", "You can read this but not comment on it");
  addComment({
    kind: "note", itemId: noteId, authorId: userId, body: input.body ?? null, attachmentIds: input.attachmentIds, confirmed: input.confirmed,
    parentId: root.deleted_at ? root.lastReplyId : root.id
  });
  return getNoteThread(noteId, root.id, userId, options);
}

/** Resolves or reopens a thread (D1436); nobody is notified. */
export function setNoteThreadResolved(noteId: string, threadId: string, userId: string, resolved: boolean, options: ThreadViewOptions = {}): Promise<NoteCommentThread> {
  const access = noteCommentAccess(noteId, userId);
  const root = liveThread(noteId, threadId);
  if (!(access.canResolveAny || (access.canComment && root.author_id === userId))) {
    throw new CommentError(403, "NOT_ALLOWED", "Only the thread's author, an editor, or the owner can resolve it");
  }
  db.transaction(() => {
    const at = resolved ? now() : null;
    db.query(`INSERT INTO note_comment_threads (comment_id, note_id, resolved_at, resolved_by) VALUES (?, ?, ?, ?)
      ON CONFLICT (comment_id) DO UPDATE SET resolved_at = excluded.resolved_at, resolved_by = excluded.resolved_by`).run(root.id, noteId, at, resolved ? userId : null);
    audit(userId, noteId, resolved ? "note.comment_thread_resolved" : "note.comment_thread_reopened", { noteId, threadId: root.id });
  })();
  return getNoteThread(noteId, root.id, userId, options);
}

function readAt(noteId: string, userId: string) {
  return (db.query("SELECT read_at FROM note_comment_reads WHERE note_id = ? AND user_id = ?").get(noteId, userId) as { read_at: string } | null)?.read_at ?? null;
}

/**
 * Marks the note's comments read for the caller up to `upTo` (the newest comment time the panel showed
 * them, review L2), or up to now without it. Never later than now, and never moves the marker back.
 */
export function markNoteCommentsRead(noteId: string, userId: string, upTo?: string | null): { lastReadAt: string } {
  noteCommentAccess(noteId, userId);
  const current = now();
  const asked = upTo ? new Date(upTo) : null;
  const at = asked && !Number.isNaN(asked.getTime()) && asked.toISOString() < current ? asked.toISOString() : current;
  db.query(`INSERT INTO note_comment_reads (note_id, user_id, read_at) VALUES (?, ?, ?)
    ON CONFLICT (note_id, user_id) DO UPDATE SET read_at = max(read_at, excluded.read_at)`).run(noteId, userId, at);
  return { lastReadAt: readAt(noteId, userId) ?? at };
}

/**
 * The badge without loading every comment: open threads shown (a live root, or a deleted one with live
 * replies, not resolved), and live comments by other people newer than the caller's read marker.
 */
export function noteCommentSummary(noteId: string, userId: string): NoteCommentSummary {
  noteCommentAccess(noteId, userId);
  const { open } = threadTotals(noteId);
  const since = readAt(noteId, userId);
  const unread = (db.query(`SELECT COUNT(*) AS count FROM item_comments
    WHERE item_kind = 'note' AND item_id = ? AND deleted_at IS NULL AND (author_id IS NULL OR author_id != ?) AND (? IS NULL OR created_at > ?)`)
    .get(noteId, userId, since, since) as { count: number }).count;
  return { open, unread };
}
