import { audit, db, now } from "../db";
import { setMessageHostAccess } from "../attachments/hosts";
import { ATTACHMENTS_FOLDER_KIND, binIfOrphanedAttachment } from "../attachments/service";
import { isReferencedNow, referencedDocuments } from "../attachments/references";
import { UNLINKED_GRACE_MS } from "../attachments/sweep";
import { forgetMessageUpload, madeForMessages } from "./draftUploads";
import { sourceAccessChangedHook } from "../knowledge/hooks";
import { linkChanged } from "../attachments/undoTickets";
import { keyMayLinkAttachment } from "../attachments/keyLinks";
import { openObjectForRead } from "../documentStorage";
import { keyReach } from "../keyResources";
import type { McpKeyContext } from "../mcpToolKit";
import { can } from "../team/roles";
import { userRole } from "../team/userRole";
import { logger } from "../log";
import { MESSAGE_LIMITS, isDmKind, type MessageFile } from "../../shared/messages";
import { account, channelLevel, isUuid, keyReachesKind, levelAtLeast, ownerKindOf, type ChannelRow } from "./access";
import { IMAGE_HEADER_BYTES, imageSize, MEASURED_TYPES } from "./imageSize";

/**
 * Files on messages (docs/plan/MESSAGES.md §8.2, D1553, T779, T784). A file is an attachment link
 * (host kind `message`) to a document in its uploader's Files; `message_files` (migration 175) mirrors
 * each link with the image's width and height. The link table is the access source: the document
 * routes (metadata, bytes, ranges) ask the host, and the host asks the module's one predicate, so a
 * file is readable by whoever can read its message's conversation now, and by nobody else (never in
 * another person's Files lists, search, or MCP file tools; keys reach it only through the attachment
 * tools, within the key's own reach).
 *
 * Attaching: a person whose team role may upload (`files.upload`: admins and members), on a message
 * they post, with documents they own: an upload made with `?attachTo=message` (their Attachments
 * folder), or a Files item they confirm (`confirmFiles`, the D396 rule: 409 CONFIRM_REQUIRED
 * otherwise). Keys attach only Attachments-folder files of their owner (the calendar tools' rule),
 * with `files:write`. Up to 10 per message. Dimensions are read here from the stored bytes (never from
 * the client) before the post's transaction; the links are written inside it.
 */

const log = logger("messages");

// ---------------------------------------------------------------- the host (registered with the attachment registry)

const messageChannel = (messageId: string) => {
  if (!isUuid(messageId)) return null;
  const row = db.query(`SELECT m.id AS message_id, m.author_user_id, m.deleted_at AS message_deleted_at, c.* FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ?`)
    .get(messageId.toLowerCase()) as (ChannelRow & { message_id: string; author_user_id: string | null; message_deleted_at: string | null }) | null;
  return row && row.message_deleted_at === null ? row : null;
};

/**
 * Whether a key reaches a conversation (D1537): `messages:read` over it (a grant for every channel
 * covers channels, never DMs; a DM only when named) and its owner a live member of it now.
 */
export function keyReachesChannel(key: McpKeyContext, channel: Pick<ChannelRow, "id" | "kind"> & ChannelRow) {
  const reach = keyReach(key, "messages:read");
  if (reach === null) return false;
  if (!keyReachesKind(channel.kind, reach === "all" ? "all" : reach.kinds.get("channel") ?? new Set<string>(), channel.id, ownerKindOf(key.userId))) return false;
  return levelAtLeast(channelLevel(channel, key.userId), "post");
}

// Who may read a message's files is SQL in the registry (hosts.ts, from `readableChannelSql`, the one predicate, T779).
setMessageHostAccess({
  ownerOf: (messageId) => messageChannel(messageId)?.author_user_id ?? null,
  title: (messageId) => {
    const channel = messageChannel(messageId);
    if (!channel) return null;
    return isDmKind(channel.kind) ? "A direct message" : `A message in #${channel.name ?? ""}`;
  },
  keyReaches: (key, messageId) => {
    const channel = messageChannel(messageId);
    return channel !== null && keyReachesChannel(key, channel);
  }
});

// ---------------------------------------------------------------- who may attach

/** Whether the person's team role may upload (D1553: admins and members; the role is a ceiling, D71). */
export function mayAttach(userId: string) {
  const user = account(userId);
  const role = userRole(userId);
  return user !== null && user.disabled_at === null && role !== null && can(role, "files.upload");
}

export class FileRefusal extends Error {
  constructor(readonly status: 400 | 403 | 409, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

// ---------------------------------------------------------------- preparing (before the transaction)

export type PreparedFile = { documentId: string; width: number | null; height: number | null; fromFiles: boolean };

type OwnedDocument = { id: string; name: string; mime_type: string; size_bytes: number; system_kind: string | null };

/** A live Files document the person owns (not a whiteboard), or null: the only kind anyone attaches (T341). */
export function ownedAttachable(documentId: string, userId: string): OwnedDocument | null {
  if (!isUuid(documentId)) return null;
  return db.query(`SELECT d.id, d.name, d.mime_type, d.size_bytes, f.system_kind FROM documents d LEFT JOIN folders f ON f.id = d.folder_id
    WHERE d.id = ? AND d.owner_id = ? AND d.deleted_at IS NULL AND d.purge_started_at IS NULL AND d.purpose = 'file'
      AND NOT EXISTS (SELECT 1 FROM whiteboards w WHERE w.document_id = d.id)`).get(documentId.toLowerCase(), userId) as OwnedDocument | null;
}

/** Width and height from the first bytes of the stored object (bounded read, no decode); null when not an image or unreadable. */
export async function measureDocument(document: Pick<OwnedDocument, "id" | "mime_type" | "size_bytes">) {
  if (!MEASURED_TYPES.has(document.mime_type) || document.size_bytes < 10) return null;
  try {
    const opened = await openObjectForRead(document.id, document.size_bytes);
    const want = Math.min(document.size_bytes, IMAGE_HEADER_BYTES);
    const reader = opened.stream(0, want - 1).getReader();
    const buffer = new Uint8Array(want);
    let filled = 0;
    try {
      while (filled < want) {
        const { value, done } = await reader.read();
        if (done || !value) break;
        const take = Math.min(value.length, want - filled);
        buffer.set(value.subarray(0, take), filled);
        filled += take;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      await opened.close().catch(() => undefined);
    }
    return imageSize(buffer.subarray(0, filled));
  } catch (error) {
    log.warn("Could not read an image's dimensions", { doc: document.id.slice(0, 8), err: error });
    return null;
  }
}

/**
 * Checks the files of a post (or a forward) and measures the images, before the write's transaction.
 * `key`: a key posting as its owner (Attachments-folder files only, under its own reach, T354).
 */
export async function prepareFiles(userId: string, fileIds: readonly string[] | undefined, options: { confirmed?: boolean; key?: McpKeyContext | null } = {}): Promise<PreparedFile[]> {
  const ids = [...new Set((fileIds ?? []).map((id) => String(id).toLowerCase()))];
  if (!ids.length) return [];
  if (ids.length > MESSAGE_LIMITS.filesPerMessage) throw new FileRefusal(400, "TOO_MANY_FILES", `A message can have up to ${MESSAGE_LIMITS.filesPerMessage} files`, { limit: MESSAGE_LIMITS.filesPerMessage });
  if (!mayAttach(userId)) throw new FileRefusal(403, "UPLOAD_NOT_ALLOWED", "Your team role cannot attach files; you can still post text");
  const prepared: PreparedFile[] = [];
  for (const id of ids) {
    const document = ownedAttachable(id, userId);
    const key = options.key && !options.key.person ? options.key : null;
    // Keys: their owner's Attachments-folder files only, never one linked where the key cannot reach (the calendar tools' rule).
    if (!document || (key && (document.system_kind !== ATTACHMENTS_FOLDER_KIND || !keyMayLinkAttachment(key, document.id)))) {
      throw new FileRefusal(400, "FILE_NOT_FOUND", "One of the files was not found", { fileId: id });
    }
    const fromFiles = document.system_kind !== ATTACHMENTS_FOLDER_KIND;
    if (fromFiles && options.confirmed !== true) {
      throw new FileRefusal(409, "CONFIRM_REQUIRED", `People who can read this conversation will be able to open ${document.name}`, { fileId: id, documentName: document.name });
    }
    const size = await measureDocument(document);
    prepared.push({ documentId: document.id, width: size?.width ?? null, height: size?.height ?? null, fromFiles });
  }
  return prepared;
}

// ---------------------------------------------------------------- linking (inside the transaction)

/** Links prepared files to a new message (call inside its transaction); re-checks each is still the person's live file. */
export function linkFiles(messageId: string, userId: string, files: readonly PreparedFile[]) {
  const at = now();
  files.forEach((file, position) => {
    if (!ownedAttachable(file.documentId, userId)) throw new FileRefusal(400, "FILE_NOT_FOUND", "One of the files was not found", { fileId: file.documentId });
    db.query("INSERT INTO attachment_links (host_kind, host_id, document_id, part_id, position, linked_by, created_at) VALUES ('message', ?, ?, NULL, ?, ?, ?)")
      .run(messageId, file.documentId, position, userId, at);
    db.query("INSERT INTO message_files (message_id, document_id, position, width, height) VALUES (?, ?, ?, ?, ?)").run(messageId, file.documentId, position, file.width, file.height);
    linkChanged("message", messageId, file.documentId);
    audit(userId, null, "attachment.link", { hostKind: "message", hostId: messageId, documentId: file.documentId, ...(file.fromFiles ? { fromFiles: true } : {}) });
  });
}

/**
 * Removes a message's files (call inside the write): all of them (a delete), or `documentIds` (an edit).
 * The documents stay in their owner's Files; an Attachments-folder file nothing links any more is binned
 * by the attachment sweeper after a day (D395). Returns the ids removed.
 */
export function unlinkFiles(messageId: string, documentIds?: readonly string[]) {
  const rows = documentIds
    ? db.query("DELETE FROM attachment_links WHERE host_kind = 'message' AND host_id = ? AND document_id IN (SELECT value FROM json_each(?)) RETURNING document_id").all(messageId, JSON.stringify(documentIds.map((id) => id.toLowerCase())))
    : db.query("DELETE FROM attachment_links WHERE host_kind = 'message' AND host_id = ? RETURNING document_id").all(messageId);
  const removed = (rows as Array<{ document_id: string }>).map((row) => row.document_id);
  for (const id of removed) linkChanged("message", messageId, id);
  return removed;
}

// ---------------------------------------------------------------- a removed chip's upload (MSG-F, T807)

/**
 * The person's own draft upload, as the attachment sweeper would bin it a day later: a document they
 * uploaded for a message (`?attachTo=message`, noted by draftUploads.ts), live, in their Attachments folder (where `?attachTo=` uploads go; a Files item picked "From Files"
 * lives in another folder and never qualifies), uploaded within the sweeper's grace period, that nothing
 * links anywhere (no message holds it yet, nor any other host).
 */
function draftUpload(documentId: string, userId: string): boolean {
  if (!isUuid(documentId)) return false;
  // Review F (L1): only an upload the message box made (`?attachTo=message`), never one for another host.
  if (!madeForMessages(documentId.toLowerCase(), userId, UNLINKED_GRACE_MS)) return false;
  return Boolean(db.query(`SELECT 1 FROM documents d JOIN folders f ON f.id = d.folder_id AND f.system_kind = '${ATTACHMENTS_FOLDER_KIND}'
    WHERE d.id = ? AND d.owner_id = ? AND d.deleted_at IS NULL AND d.purge_started_at IS NULL AND d.created_at >= ?
      AND NOT EXISTS (SELECT 1 FROM attachment_links l WHERE l.document_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM card_attachments ca WHERE ca.document_id = d.id)
      AND NOT EXISTS (SELECT 1 FROM collection_row_attachments ra WHERE ra.document_id = d.id)`)
    .get(documentId.toLowerCase(), userId, new Date(Date.now() - UNLINKED_GRACE_MS).toISOString()));
}

/**
 * `DELETE /api/messages/uploads/:id` (MSG-F, T807): the composer removed the chip of a file uploaded for
 * this draft, so the upload goes to its owner's Bin now instead of after the sweeper's day (restorable
 * there, purged later like any binned file). False (the route's 404) for anything else: another
 * person's upload, a Files item, a file a message (or any host) holds, one a note draft or whiteboard
 * still references, an old upload, a made-up id.
 *
 * Race with sending the same file: the bin re-checks in its own transaction that nothing links it, and
 * the post's `linkFiles` re-checks in the post's transaction that the document is live, so one of the
 * two wins: a message with the file (this answers 404), or no message (the post fails FILE_NOT_FOUND).
 */
export async function discardDraftUpload(documentId: string, userId: string): Promise<boolean> {
  if (!draftUpload(documentId, userId)) return false;
  const id = documentId.toLowerCase();
  if ((await referencedDocuments([id])).has(id)) return false;
  const binned = db.transaction(() => draftUpload(id, userId) && !isReferencedNow(id) && binIfOrphanedAttachment(id, userId, { notify: false }))();
  if (binned) { forgetMessageUpload(id); sourceAccessChangedHook({ kind: "document", ids: [id] }); }
  return binned;
}

/** How many files a message has now. */
export const fileCount = (messageId: string) => (db.query("SELECT COUNT(*) AS n FROM attachment_links WHERE host_kind = 'message' AND host_id = ?").get(messageId) as { n: number }).n;

// ---------------------------------------------------------------- reading

type FileRow = { message_id: string; document_id: string; name: string; mime_type: string; preview_kind: MessageFile["previewKind"]; size_bytes: number; deleted_at: string | null; width: number | null; height: number | null };

/** Each message's files as anyone who can read it sees them (the message is readable; the host grants the bytes). */
export function filesOf(messageIds: readonly string[]): Map<string, MessageFile[]> {
  const result = new Map<string, MessageFile[]>();
  if (!messageIds.length) return result;
  const rows = db.query(`SELECT l.host_id AS message_id, l.document_id, d.name, d.mime_type, d.preview_kind, d.size_bytes, d.deleted_at, mf.width, mf.height
    FROM attachment_links l JOIN documents d ON d.id = l.document_id
    LEFT JOIN message_files mf ON mf.message_id = l.host_id AND mf.document_id = l.document_id
    WHERE l.host_kind = 'message' AND l.host_id IN (SELECT value FROM json_each(?)) ORDER BY l.position, l.created_at, l.document_id`).all(JSON.stringify(messageIds)) as FileRow[];
  for (const row of rows) {
    const list = result.get(row.message_id) ?? [];
    // In its owner's Bin: "File removed", no name (D409, T351).
    list.push(row.deleted_at !== null
      ? { id: row.document_id, removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null }
      : {
        id: row.document_id, removed: false, name: row.name, mime: row.mime_type, size: row.size_bytes, previewKind: row.preview_kind, width: row.width, height: row.height,
        url: `/api/files/${row.document_id}/content?disposition=inline`, downloadUrl: `/api/files/${row.document_id}/content`
      });
    result.set(row.message_id, list);
  }
  return result;
}

/** The live documents a message carries that `userId` owns, with their stored dimensions (forwarding, D1554). */
export function ownedFilesOf(messageId: string, userId: string): Array<{ documentId: string; name: string; owned: boolean; fromFiles: boolean; width: number | null; height: number | null }> {
  return (db.query(`SELECT l.document_id, d.name, d.owner_id, d.deleted_at, f.system_kind, mf.width, mf.height FROM attachment_links l JOIN documents d ON d.id = l.document_id
    LEFT JOIN folders f ON f.id = d.folder_id
    LEFT JOIN message_files mf ON mf.message_id = l.host_id AND mf.document_id = l.document_id
    WHERE l.host_kind = 'message' AND l.host_id = ? ORDER BY l.position, l.created_at, l.document_id`).all(messageId) as Array<{ document_id: string; name: string; owner_id: string; deleted_at: string | null; system_kind: string | null; width: number | null; height: number | null }>)
    .filter((row) => row.deleted_at === null)
    // `fromFiles`: a Files item (not an Attachments-folder upload), which needs the D396 confirm wherever it goes.
    .map((row) => ({ documentId: row.document_id, name: row.name, owned: row.owner_id === userId, fromFiles: row.system_kind !== ATTACHMENTS_FOLDER_KIND, width: row.width, height: row.height }));
}
