import { api } from "../../api";
import type { NoteAnchor } from "../../../shared/noteAnchors";
import type { NoteCommentSummary, NoteCommentThread, NoteCommentThreadsResponse } from "../../../shared/noteComments";

/**
 * Note comment threads over HTTP (docs/plan/NOTE_COMMENTS.md §5, docs/plan/API_CONTRACTS.md "Note
 * comments"). Editing, deleting (Undo), reactions, and files use the generic item comment calls in
 * src/ui/workspaceApi.ts with kind "note".
 */

const base = (noteId: string) => `/notes/${encodeURIComponent(noteId)}/comment-threads`;
const threadPath = (noteId: string, threadId: string) => `${base(noteId)}/${encodeURIComponent(threadId)}`;

const writeBody = (body: string, attachmentIds: readonly string[]) => ({ ...(body ? { body } : {}), ...(attachmentIds.length ? { attachmentIds } : {}) });

export const listNoteThreads = (noteId: string) => api<NoteCommentThreadsResponse>(base(noteId));
export const noteThreadSummary = (noteId: string) => api<NoteCommentSummary>(`${base(noteId)}/summary`);
export const getNoteThread = (noteId: string, threadId: string) => api<{ thread: NoteCommentThread }>(threadPath(noteId, threadId));

export const startNoteThread = (noteId: string, body: string, attachmentIds: readonly string[], anchor: NoteAnchor | null) =>
  api<{ thread: NoteCommentThread }>(base(noteId), { method: "POST", body: JSON.stringify({ ...writeBody(body, attachmentIds), ...(anchor ? { anchor } : {}) }) });

export const replyToNoteThread = (noteId: string, threadId: string, body: string, attachmentIds: readonly string[]) =>
  api<{ thread: NoteCommentThread }>(`${threadPath(noteId, threadId)}/replies`, { method: "POST", body: JSON.stringify(writeBody(body, attachmentIds)) });

export const setNoteThreadResolved = (noteId: string, threadId: string, resolved: boolean) =>
  api<{ thread: NoteCommentThread }>(threadPath(noteId, threadId), { method: "PATCH", body: JSON.stringify({ resolved }) });

/** Marks read up to `upTo` (the newest comment the panel showed, review L2), or up to now without it. */
export const markNoteCommentsRead = (noteId: string, upTo?: string | null) =>
  api<{ lastReadAt: string }>(`${base(noteId)}/read`, { method: "POST", body: JSON.stringify(upTo ? { upTo } : {}) });
