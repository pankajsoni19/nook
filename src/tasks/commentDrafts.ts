import type { UploadedAttachment } from "./tasksApi";

/**
 * D1745: a comment typed on a card but not posted is kept when the card closes (Back, Escape, ×, a tap
 * outside) and is back in the box when the card opens again in this tab, Forward included. Kept in
 * this tab's memory only (nothing is written to storage), per signed-in person and card: the stored
 * text (mentions in their `@[Name](user:<id>)` form, so they come back live) and the files already
 * uploaded for it. Posting, or emptying the box and its files, forgets it; so does signing out, and a
 * different person signing in on the same tab never sees another's.
 */
export type CommentDraft = { text: string; files: UploadedAttachment[] };

const MAX_DRAFTS = 50;
let owner: string | null = null;
const drafts = new Map<string, CommentDraft>();

function useFor(userId: string) {
  if (owner !== userId) { drafts.clear(); owner = userId; }
}

/**
 * The draft kept for this person's comment on `cardId`, or null. A file picked from Files comes back
 * without its "share wider" confirmation: the card's readers may have changed since, so posting
 * asks again (Amendment 2026-12-09 to D1745).
 */
export function readCommentDraft(userId: string, cardId: string): CommentDraft | null {
  useFor(userId);
  const draft = drafts.get(cardId);
  if (!draft) return null;
  return { text: draft.text, files: draft.files.map(({ confirmed: _confirmed, ...file }) => file) };
}

/**
 * A posted comment's draft is forgotten as soon as the post succeeds, even when the card closed
 * while it was in flight (the closed dialog never empties its box).
 */
export function forgetCommentDraft(userId: string, cardId: string) {
  useFor(userId);
  drafts.delete(cardId);
}

/** Keeps (or, when the box and its files are empty, forgets) the draft for `cardId`. */
export function writeCommentDraft(userId: string, cardId: string, text: string, files: readonly UploadedAttachment[]) {
  useFor(userId);
  drafts.delete(cardId);
  if (!text.trim() && files.length === 0) return;
  drafts.set(cardId, { text, files: [...files] });
  while (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

/** Signing out forgets every draft. */
export function clearCommentDrafts() {
  drafts.clear();
  owner = null;
}
