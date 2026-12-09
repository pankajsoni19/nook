/**
 * Uploads made for a Messages draft (review F, L1, D1603): `POST /api/documents?attachTo=message` notes
 * the new document here, so `DELETE /api/messages/uploads/:id` (T807) bins only what the message box
 * uploaded, never a fresh unlinked upload made for a note, an event, a card or a chat draft. The
 * documents table keeps no host for an upload (its `purpose` CHECK is frozen), so this is the process's
 * memory, kept as long as the attachment sweeper's grace and at most `MAX` entries: after a restart a
 * removed chip's upload answers 404 and the sweeper bins it a day later, as before MSG-F. Imports
 * nothing, so the upload route can call it without loading Messages.
 */
const MAX = 10_000;
const uploads = new Map<string, { userId: string; at: number }>();

export function rememberMessageUpload(documentId: string, userId: string, at = Date.now()) {
  uploads.delete(documentId);
  uploads.set(documentId, { userId, at });
  // Oldest first (insertion order): the cap drops the oldest.
  while (uploads.size > MAX) uploads.delete(uploads.keys().next().value!);
}

/** Whether `userId` uploaded `documentId` for a Messages draft within the last `graceMs`. */
export function madeForMessages(documentId: string, userId: string, graceMs: number, now = Date.now()) {
  const entry = uploads.get(documentId);
  if (!entry) return false;
  if (entry.at < now - graceMs) { uploads.delete(documentId); return false; }
  return entry.userId === userId;
}

export const forgetMessageUpload = (documentId: string) => { uploads.delete(documentId); };
