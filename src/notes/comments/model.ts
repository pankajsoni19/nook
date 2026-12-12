import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { ItemComment } from "../../../shared/itemActivity";
import { buildAnchorIn, collapseText, locateAnchorIn, type CollapsedText, type NoteAnchor } from "../../../shared/noteAnchors";
import type { NoteCommentThread } from "../../../shared/noteComments";

/**
 * The comments panel's logic (docs/plan/NOTE_COMMENTS.md §3, §8), kept out of the components so it
 * is tested on its own: the Open / Resolved filter and its counts, unread comments, which filter a
 * focused thread needs, and the map between the editor's document and the plain text
 * `locateAnchor` / `buildAnchor` work on (blocks separated by one space). Pure functions.
 */

export type ThreadFilter = "open" | "resolved";

export const threadFilterOf = (thread: Pick<NoteCommentThread, "resolved">): ThreadFilter => thread.resolved ? "resolved" : "open";

export function threadCounts(threads: readonly Pick<NoteCommentThread, "resolved">[]) {
  let resolved = 0;
  for (const thread of threads) if (thread.resolved) resolved += 1;
  return { open: threads.length - resolved, resolved };
}

type Counts = { open: number; resolved: number };

/**
 * The panel's Open and Resolved counts (BL-7): the server's totals for the whole note (the list holds at
 * most NOTE_THREADS_MAX threads), moved by what changed in the loaded threads since they came (a thread
 * started, resolved or reopened here). Without totals (an older server), the loaded threads' counts.
 */
export function shownThreadCounts(threads: readonly Pick<NoteCommentThread, "resolved">[], totals: Counts | undefined, atLoad: Counts) {
  const now = threadCounts(threads);
  if (!totals) return now;
  return { open: Math.max(0, totals.open + now.open - atLoad.open), resolved: Math.max(0, totals.resolved + now.resolved - atLoad.resolved) };
}

const byStart = (a: NoteCommentThread, b: NoteCommentThread) => a.root.createdAt < b.root.createdAt ? -1 : a.root.createdAt > b.root.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The threads one filter shows, oldest first (D1445). */
export function filterThreads(threads: readonly NoteCommentThread[], filter: ThreadFilter): NoteCommentThread[] {
  return threads.filter((thread) => threadFilterOf(thread) === filter).sort(byStart);
}

/** A thread's comments, root first. */
export const threadComments = (thread: Pick<NoteCommentThread, "root" | "replies">): ItemComment[] => [thread.root, ...thread.replies];

/** A comment someone else wrote after the viewer last marked the note read (all of them without a marker). */
export function isUnread(comment: Pick<ItemComment, "authorId" | "createdAt" | "deleted">, viewerId: string, lastReadAt: string | null) {
  if (comment.deleted || comment.authorId === viewerId) return false;
  return lastReadAt === null || comment.createdAt > lastReadAt;
}

export const threadUnread = (thread: NoteCommentThread, viewerId: string, lastReadAt: string | null) =>
  threadComments(thread).some((comment) => isUnread(comment, viewerId, lastReadAt));

export const unreadCount = (threads: readonly NoteCommentThread[], viewerId: string, lastReadAt: string | null) =>
  threads.reduce((sum, thread) => sum + threadComments(thread).filter((comment) => isUnread(comment, viewerId, lastReadAt)).length, 0);

/** The newest comment time in the threads (what the panel showed, review L2), or null when there is none. */
export function newestCommentAt(threads: readonly Pick<NoteCommentThread, "root" | "replies">[]): string | null {
  let newest: string | null = null;
  for (const thread of threads) for (const comment of threadComments(thread)) if (newest === null || comment.createdAt > newest) newest = comment.createdAt;
  return newest;
}

/** The list with `thread` in place of the one with its id, or added at the end. */
export function upsertThread(threads: readonly NoteCommentThread[], thread: NoteCommentThread): NoteCommentThread[] {
  const index = threads.findIndex((item) => item.id === thread.id);
  if (index < 0) return [...threads, thread];
  const next = [...threads];
  next[index] = thread;
  return next;
}

/**
 * Who sees which control (§4). `canComment` (level `comment` and up, a writing Team role) starts
 * threads, replies, and reacts; only the author edits a comment's text (the owner's `canEdit` on
 * another's comment only deletes it); a thread's `canResolve` comes from the server.
 */
export const canEditText = (comment: Pick<ItemComment, "authorId" | "canEdit" | "deleted">, viewerId: string) => comment.canEdit && !comment.deleted && comment.authorId === viewerId;
export const canDelete = (comment: Pick<ItemComment, "canEdit" | "deleted">) => comment.canEdit && !comment.deleted;

// ---------------------------------------------------------------- document ↔ text (D1432, D1433)

/**
 * The note's plain text as the anchors see it: each text character maps to its document position
 * (`from[i]`, `to[i]`); textblocks are separated by one space, which maps to the boundary between
 * them. An inline leaf (a mention, an image, a hard break) is its leaf text, or one space.
 */
export type DocText = { text: string; from: number[]; to: number[] };

type LeafSpec = { leafText?: (node: ProseMirrorNode) => string };

export function docText(doc: ProseMirrorNode): DocText {
  // Pieces joined once at the end: one string per text node, not one per character (review M1).
  const parts: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  let blocks = 0;
  let lastEnd = 0;
  /** Text: one position per character. */
  const pushText = (chars: string, start: number) => {
    parts.push(chars);
    for (let index = 0; index < chars.length; index += 1) {
      from.push(start + index);
      to.push(start + index + 1);
    }
  };
  /** A leaf or a separator: every character covers the whole range. */
  const pushSpan = (chars: string, start: number, end: number) => {
    parts.push(chars);
    for (let index = 0; index < chars.length; index += 1) {
      from.push(start);
      to.push(end);
    }
  };
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (blocks > 0) pushSpan(" ", lastEnd, lastEnd);
    blocks += 1;
    const contentStart = pos + 1;
    node.forEach((child, offset) => {
      const start = contentStart + offset;
      if (child.isText) pushText(child.text ?? "", start);
      else pushSpan((child.type.spec as LeafSpec).leafText?.(child) || " ", start, start + child.nodeSize);
    });
    lastEnd = contentStart + node.content.size;
    return false;
  });
  return { text: parts.join(""), from, to };
}

const collapsedTexts = new WeakMap<DocText, CollapsedText>();

/** The map's text collapsed (collapseText), made once per map, that is once per document version (review M1). */
export function collapsedOf(map: DocText): CollapsedText {
  let collapsed = collapsedTexts.get(map);
  if (!collapsed) {
    collapsed = collapseText(map.text);
    collapsedTexts.set(map, collapsed);
  }
  return collapsed;
}

/** The document range of text offsets `[start, end)`, or null when it holds no character. */
export function textRangeToDoc(map: DocText, start: number, end: number): { from: number; to: number } | null {
  if (end <= start || start < 0 || end > map.text.length) return null;
  const from = map.from[start]!;
  const to = map.to[end - 1]!;
  return to > from ? { from, to } : null;
}

/** First index whose value is ≥ `target` in a non-decreasing list. */
function lowerBound(list: readonly number[], target: number) {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (list[mid]! < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The text offsets of the characters inside document range `[from, to)`, or null when none is. */
export function docRangeToText(map: DocText, from: number, to: number): { start: number; end: number } | null {
  const start = lowerBound(map.from, Math.min(from, to));
  // The characters ending at or before `to`: their count is the end offset.
  const end = lowerBound(map.to, Math.max(from, to) + 1);
  return end > start ? { start, end } : null;
}

/** The anchor to store for a selection (`buildAnchor` over the document's text), or null for no text. */
export function selectionAnchor(map: DocText, from: number, to: number): NoteAnchor | null {
  const range = docRangeToText(map, from, to);
  return range ? buildAnchorIn(collapsedOf(map), range.start, range.end) : null;
}

export type LocatedAnchor = { id: string; from: number; to: number };

/**
 * Where each anchored thread's quote sits in the document (D1433), resolved ones included (the panel
 * needs to know whether their text is still there); a quote that is not in the text is left out (an
 * orphan, D1434). The text is collapsed once for all of them (review M1).
 */
export function locateAnchoredThreads(map: DocText, threads: readonly Pick<NoteCommentThread, "id" | "anchor" | "resolved">[]): Array<LocatedAnchor & { resolved: boolean }> {
  const located: Array<LocatedAnchor & { resolved: boolean }> = [];
  const collapsed = threads.some((thread) => thread.anchor) ? collapsedOf(map) : null;
  for (const thread of threads) {
    if (!thread.anchor || !collapsed) continue;
    const range = locateAnchorIn(collapsed, thread.anchor);
    const doc = range && textRangeToDoc(map, range.start, range.end);
    if (doc) located.push({ id: thread.id, ...doc, resolved: thread.resolved });
  }
  return located;
}

/** The highlighted threads: open and located (resolved threads are not highlighted, D1433). */
export function locateThreads(map: DocText, threads: readonly Pick<NoteCommentThread, "id" | "anchor" | "resolved">[]): LocatedAnchor[] {
  return locateAnchoredThreads(map, threads.filter((thread) => !thread.resolved)).map(({ id, from, to }) => ({ id, from, to }));
}

type AnchorShown = "none" | "located" | "orphan" | "unknown" | "hidden";

/**
 * Whether a thread's quote is in the text the reader is shown: "none" for a thread on the whole note,
 * "orphan" when its quote is gone ("Original text removed"), "hidden" when the server sent no quote
 * because it is on text this reader may not see (review M2).
 */
export function anchorState(map: DocText | null, thread: Pick<NoteCommentThread, "anchor"> & { anchorHidden?: boolean }): AnchorShown {
  if (!thread.anchor) return thread.anchorHidden ? "hidden" : "none";
  if (!map) return "unknown";
  return locateAnchorIn(collapsedOf(map), thread.anchor) ? "located" : "orphan";
}

/** anchorState from the ids the editor located (no matching again on each render, review M1). */
export function anchorStateOf(located: ReadonlySet<string> | null, thread: Pick<NoteCommentThread, "id" | "anchor"> & { anchorHidden?: boolean }): AnchorShown {
  if (!thread.anchor) return thread.anchorHidden ? "hidden" : "none";
  if (!located) return "unknown";
  return located.has(thread.id) ? "located" : "orphan";
}

/** Whether two id sets hold the same ids. */
export const sameIds = (a: ReadonlySet<string> | null, b: ReadonlySet<string> | null) => a === b || (a !== null && b !== null && a.size === b.size && [...a].every((id) => b.has(id)));
