import type { ItemComment } from "../../shared/itemActivity";
import type { NoteCommentThread } from "../../shared/noteComments";

/** Note comment fixtures for the client tests (tests/noteComments*.test.ts*). */

let counter = 0;
const uuidFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function comment(over: Partial<ItemComment> = {}): ItemComment {
  counter += 1;
  const at = `2026-12-01T10:${String(Math.floor(counter / 60) % 60).padStart(2, "0")}:${String(counter % 60).padStart(2, "0")}.000Z`;
  return { id: uuidFor(counter), itemKind: "note", itemId: "n1", parentId: null, authorId: "u-ann", authorName: "Ann Author", authorAvatarUrl: null, body: "Hi", deleted: false, createdAt: at, updatedAt: at, canEdit: false, reactions: [], attachments: [], ...over };
}

export function thread(over: Partial<NoteCommentThread> & { rootOver?: Partial<ItemComment> } = {}): NoteCommentThread {
  const { rootOver, ...rest } = over;
  const root = comment(rootOver);
  return { id: root.id, noteId: root.itemId, anchor: null, anchorHidden: false, resolved: false, resolvedAt: null, resolvedByName: null, canResolve: false, root, replies: [], lastActivityAt: root.createdAt, ...rest };
}
