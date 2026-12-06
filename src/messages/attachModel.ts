import { MESSAGE_LIMITS, type MessageFile } from "../../shared/messages";

/**
 * Files on messages in the client (docs/plan/MESSAGES.md §8.2, D1553). Pure: the composer's queue of
 * pending files (add, remove, retry, the 10-file limit, the role rule), what a paste or a drop carries,
 * whether Send may go (and why not), and the size of an image's box in the timeline, computed from the
 * stored width and height before any byte arrives, so nothing moves when the image loads (layout shift 0).
 */

export const FILES_MAX = MESSAGE_LIMITS.filesPerMessage;

/** One file in the composer before it is sent: an upload (with progress) or a document picked from Files. */
export type QueuedFile = {
  key: string;
  name: string;
  size: number;
  mime: string;
  status: "uploading" | "done" | "failed";
  /** 0–1 while uploading. */
  progress: number;
  /** The stored document's id once uploaded (or the picked document's). */
  documentId: string | null;
  error: string | null;
  /** A local preview for images (an object URL), null otherwise. */
  previewUrl: string | null;
  width: number | null;
  height: number | null;
  /** Picked from Files outside the Attachments folder, after the person confirmed (sent as `confirmFiles`). */
  confirmed: boolean;
  /** Where it came from: an upload can be retried; a picked document cannot fail. */
  source: "upload" | "files";
};

/** Why nothing more can be attached, or null. `canAttach`: the conversation's `you.canAttach`. */
export function attachRefusal(canAttach: boolean, count: number): string | null {
  if (!canAttach) return "Your role can't attach files here. You can still send text.";
  if (count >= FILES_MAX) return `That's the most: a message can have ${FILES_MAX} files.`;
  return null;
}

/**
 * Adds files to the queue up to the limit; `refused` says why some (or all) were left out. The caller
 * makes the queued entries (`make`) so keys and previews stay outside this pure function.
 */
export function addToQueue<T>(queue: readonly QueuedFile[], incoming: readonly T[], make: (item: T) => QueuedFile, canAttach: boolean): { queue: QueuedFile[]; refused: string | null; added: QueuedFile[] } {
  if (!incoming.length) return { queue: [...queue], refused: null, added: [] };
  const first = attachRefusal(canAttach, queue.length);
  if (first) return { queue: [...queue], refused: first, added: [] };
  const room = FILES_MAX - queue.length;
  const added = incoming.slice(0, room).map(make);
  const refused = incoming.length > room ? `Only ${FILES_MAX} files fit in one message: ${incoming.length - room === 1 ? "1 file was" : `${incoming.length - room} files were`} left out.` : null;
  return { queue: [...queue, ...added], refused, added };
}

export const removeFromQueue = (queue: readonly QueuedFile[], key: string) => queue.filter((item) => item.key !== key);

export function patchQueued(queue: readonly QueuedFile[], key: string, change: Partial<QueuedFile>): QueuedFile[] {
  return queue.map((item) => item.key === key ? { ...item, ...change } : item);
}

/** An upload starting again (Retry): back to uploading at 0 %. */
export const retryQueued = (queue: readonly QueuedFile[], key: string) => patchQueued(queue, key, { status: "uploading", progress: 0, error: null });

/**
 * Whether Send may go, and the reason shown when it may not because of the files: uploads still
 * running, or one that failed (retry or remove it). Text or at least one file is needed.
 */
export function sendGate(queue: readonly QueuedFile[], hasText: boolean): { canSend: boolean; reason: string | null } {
  if (queue.some((item) => item.status === "uploading")) {
    const left = queue.filter((item) => item.status === "uploading").length;
    return { canSend: false, reason: left === 1 ? "Uploading 1 file…" : `Uploading ${left} files…` };
  }
  if (queue.some((item) => item.status === "failed")) return { canSend: false, reason: "A file did not upload: retry or remove it." };
  return { canSend: hasText || queue.length > 0, reason: null };
}

/** What a drag or a paste carries: files (attach them), or anything else (left to the browser). */
export function transferKind(types: readonly string[] | null | undefined): "files" | "other" {
  return (types ?? []).includes("Files") ? "files" : "other";
}

/** A queued file as the optimistic row draws it (same geometry as the sent message's file). */
export function pendingFileView(item: QueuedFile): MessageFile {
  return {
    id: item.documentId ?? item.key, removed: false, name: item.name, mime: item.mime, size: item.size,
    previewKind: isImageMime(item.mime) ? "image" : "none", width: item.width, height: item.height, url: item.previewUrl, downloadUrl: null
  };
}

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
/** The image types the timeline previews (the server reads their dimensions, D1553). */
export const isImageMime = (mime: string | null | undefined) => IMAGE_TYPES.has((mime ?? "").toLowerCase());

/** Whether a file on a message is drawn as an image preview (not removed, an image the server measured or not). */
export const isPreviewImage = (file: MessageFile) => !file.removed && file.previewKind === "image" && isImageMime(file.mime);

// ---------------------------------------------------------------- image boxes

/** The largest single image box (D1553): 360 × 280 on a computer, 240 wide on a phone. */
export const IMAGE_MAX = { width: 360, height: 280 } as const;
export const IMAGE_MAX_PHONE_WIDTH = 240;
/** An image without stored dimensions gets this box (contained, on the neutral placeholder). */
export const IMAGE_FALLBACK = { width: 360, height: 240 } as const;
export const GRID_GAP = 4;

/**
 * One image's box: its aspect ratio, scaled down to fit `max` (never up), at least 48 px on each side
 * (a 1×2000 strip stays visible and clickable). Unknown dimensions take the fallback box.
 */
export function imageBox(width: number | null, height: number | null, max: { width: number; height: number } = IMAGE_MAX): { width: number; height: number } {
  if (!width || !height || width <= 0 || height <= 0) {
    const scale = Math.min(1, max.width / IMAGE_FALLBACK.width, max.height / IMAGE_FALLBACK.height);
    return { width: Math.round(IMAGE_FALLBACK.width * scale), height: Math.round(IMAGE_FALLBACK.height * scale) };
  }
  const scale = Math.min(1, max.width / width, max.height / height);
  return { width: Math.max(48, Math.round(width * scale)), height: Math.max(48, Math.round(height * scale)) };
}

/**
 * Several images: a tidy grid of square cells inside the single-image width. Two images side by side,
 * three in a row, four as 2 × 2, more in rows of three. Returns the columns and the cell size.
 */
export function imageGrid(count: number, maxWidth: number = IMAGE_MAX.width): { columns: number; cell: number } {
  const columns = count <= 1 ? 1 : count === 2 || count === 4 ? 2 : 3;
  return { columns, cell: Math.floor((maxWidth - GRID_GAP * (columns - 1)) / columns) };
}

/** Splits a file name for a middle ellipsis: the stem shrinks, the extension stays (`report-final…v2.pdf`). */
export function nameParts(name: string): { stem: string; ext: string } {
  const at = name.lastIndexOf(".");
  if (at <= 0 || name.length - at > 8) return { stem: name, ext: "" };
  return { stem: name.slice(0, at), ext: name.slice(at) };
}

/**
 * The local previews of images this tab uploaded, by document id: the sent message shows the bytes it
 * already has (no flash, no request) when it replaces the optimistic row. Bounded.
 */
const localPreviews = new Map<string, string>();
export const LOCAL_PREVIEWS_MAX = 60;
export function rememberLocalPreview(documentId: string, url: string) {
  localPreviews.set(documentId, url);
  while (localPreviews.size > LOCAL_PREVIEWS_MAX) {
    const oldest = localPreviews.keys().next().value as string;
    const stale = localPreviews.get(oldest);
    localPreviews.delete(oldest);
    if (stale && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") { try { URL.revokeObjectURL(stale); } catch { /* not a blob URL */ } }
  }
}
export const localPreview = (documentId: string) => localPreviews.get(documentId) ?? null;
/** Tests. */
export const resetLocalPreviewsForTests = () => { localPreviews.clear(); };
