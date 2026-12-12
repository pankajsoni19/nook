import type { ItemComment } from "./itemActivity";
import type { NoteAnchor } from "./noteAnchors";

/**
 * Threaded comments on notes (docs/plan/NOTE_COMMENTS.md §5, D1430): a thread is a root `item_comments`
 * row (`item_kind = 'note'`, no parent) and its replies; its anchor and resolved state live in
 * `note_comment_threads`, keyed by the root's id.
 */

/** Threads one listing returns at most: the newest ones (review H1). */
export const NOTE_THREADS_MAX = 500;
/** Comments one listing returns at most (whole threads, newest first; one thread is always whole). */
export const NOTE_THREAD_COMMENTS_MAX = 2000;

export type NoteCommentThread = {
  /** The root comment's id. */
  id: string;
  noteId: string;
  /**
   * The quoted text and its context, or null for a thread on the whole note and for one whose quote
   * the reader may not see (`anchorHidden`). A reader who does not see the draft gets the quote only
   * when it is in the published text, and its context only when that is too (review M2).
   */
  anchor: NoteAnchor | null;
  /** True when the thread is on text this reader may not see (not in the published note): no quote is sent. */
  anchorHidden: boolean;
  resolved: boolean;
  resolvedAt: string | null;
  resolvedByName: string | null;
  /** Whether the viewer may resolve or reopen it (its author, `edit` and up, the owner; D1436). */
  canResolve: boolean;
  /** `deleted: true` when the root was deleted and the thread lives on for its replies. */
  root: ItemComment;
  replies: ItemComment[];
  lastActivityAt: string;
};

export type NoteCommentThreadsResponse = {
  /** Oldest first; when `truncated`, the newest NOTE_THREADS_MAX threads (or fewer, by NOTE_THREAD_COMMENTS_MAX). */
  threads: NoteCommentThread[];
  /** True when older threads were left out. */
  truncated: boolean;
  /** Whether the viewer may start threads and reply (level `comment` and up, and a writing Team role). */
  canComment: boolean;
  /** Whether the viewer may resolve or reopen every thread (`edit` and up, the owner). */
  canResolveAny: boolean;
  /** When the viewer last marked the note's comments read, or null. */
  lastReadAt: string | null;
  /** Every shown thread of the note, open and resolved, not only the ones in `threads` (BL-7). Absent from older servers. */
  totals?: { open: number; resolved: number };
};

export type NoteCommentSummary = {
  /** Open threads. */
  open: number;
  /** Live comments by other people newer than the viewer's read marker (all of them without one). */
  unread: number;
};

/** The note URL that opens the comments panel on one thread (D1442). */
export const noteThreadHref = (notePath: string, threadId: string) => `${notePath}${notePath.includes("?") ? "&" : "?"}thread=${encodeURIComponent(threadId)}`;

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A notification or mail href for a comment: a note's with the panel on its thread when `thread` is a
 * comment id; any other kind, or no thread, as it is (server/activity/commentNotify.ts, mentions.ts).
 */
export const threadHref = (kind: string, href: string, thread?: string | null) =>
  kind === "note" && typeof thread === "string" && THREAD_ID.test(thread) ? noteThreadHref(href, thread) : href;
