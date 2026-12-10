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
  /** `waiting`: queued behind the per-tab upload limit (or a busy server's retry), not sending yet. */
  status: "waiting" | "uploading" | "done" | "failed";
  /** 0–1 while uploading. */
  progress: number;
  /** The stored document's id once uploaded (or the picked document's). */
  documentId: string | null;
  error: string | null;
  /** A local preview for images (a data URL: the CSP allows `data:` images, not `blob:`), null otherwise. */
  previewUrl: string | null;
  width: number | null;
  height: number | null;
  /** Picked from Files outside the Attachments folder, after the person confirmed (sent as `confirmFiles`). */
  confirmed: boolean;
  /** Where it came from: an upload can be retried; a picked document cannot fail. */
  source: "upload" | "files";
  /** A failure that a Retry cannot fix (a file over the size limit): the chip offers Remove only. */
  final?: boolean;
};

/** Why a role may not attach (the drop overlay and the composer's note say it the same way). */
export function noAttachText(role: string | null | undefined): string {
  if (role === "guest") return "Guests can't attach files.";
  if (role === "viewer") return "Viewers can't attach files.";
  return "You can't attach files here.";
}

/**
 * Whether Send may go, and the reason shown when it may not because of the files: uploads still
 * running, or one that failed (retry or remove it). Text or at least one file is needed.
 */
export function sendGate(queue: readonly QueuedFile[], hasText: boolean, handing = 0): { canSend: boolean; reason: string | null } {
  // Review G (D1609): `handing`, files given while the upload work loads count as uploading (never sent without them).
  if (handing > 0 || queue.some((item) => item.status === "uploading" || item.status === "waiting")) {
    const left = handing + queue.filter((item) => item.status === "uploading" || item.status === "waiting").length;
    return { canSend: false, reason: left === 1 ? "Uploading 1 file…" : `Uploading ${left} files…` };
  }
  if (queue.some((item) => item.status === "failed")) return { canSend: false, reason: "A file did not upload: retry or remove it." };
  return { canSend: hasText || queue.length > 0, reason: null };
}

/**
 * Why files dropped on a pane are not taken (review C B8), or null when they are. Every drag of files
 * inside Messages is caught (the browser never opens the file in place of the app); this is the
 * overlay's line when the drop does nothing.
 */
export function dropRefusal(state: { archived: boolean; canPost: boolean; canJoin?: boolean; canAttach: boolean; gone?: boolean; loaded?: boolean; role?: string | null }): string | null {
  if (state.loaded === false) return "This conversation is still loading.";
  if (state.gone) return "This thread isn't available.";
  if (state.archived) return "This channel is archived: nobody can post in it.";
  if (!state.canPost) return state.canJoin ? "Join the channel to share files in it." : "You can read this conversation but not post in it.";
  if (!state.canAttach) return noAttachText(state.role);
  return null;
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
 * already has (no flash, no request) when it replaces the optimistic row. Bounded by count and by
 * size (least recently used go first, review C B7), one person's only (`claimLocalPreviews`), and a
 * removed chip's preview goes with it (`forgetLocalPreview`).
 */
const localPreviews = new Map<string, string>();
let localPreviewBytes = 0;
let localPreviewOwner: string | null = null;
export const LOCAL_PREVIEWS_MAX = 60;
/** About 30 MB of data URLs (a string's length counts its characters, one byte each for base64). */
export const LOCAL_PREVIEWS_MAX_BYTES = 30 * 1024 * 1024;
const dropPreview = (documentId: string) => {
  const url = localPreviews.get(documentId);
  if (url === undefined) return;
  localPreviews.delete(documentId);
  localPreviewBytes -= url.length;
};
export function rememberLocalPreview(documentId: string, url: string) {
  dropPreview(documentId);
  if (url.length > LOCAL_PREVIEWS_MAX_BYTES) return;
  localPreviews.set(documentId, url);
  localPreviewBytes += url.length;
  while (localPreviews.size > LOCAL_PREVIEWS_MAX || localPreviewBytes > LOCAL_PREVIEWS_MAX_BYTES) dropPreview(localPreviews.keys().next().value as string);
}
export function localPreview(documentId: string): string | null {
  const url = localPreviews.get(documentId);
  if (url === undefined) return null;
  // Used: it becomes the most recent.
  localPreviews.delete(documentId);
  localPreviews.set(documentId, url);
  return url;
}
export const forgetLocalPreview = (documentId: string) => dropPreview(documentId);
/** What is held now (tests: the bound's proof). */
export const localPreviewSize = () => ({ count: localPreviews.size, bytes: localPreviewBytes });
/** Previews belong to one person: another one signing in on this tab starts with none. */
export function claimLocalPreviews(userId: string) {
  if (localPreviewOwner === userId) return;
  if (localPreviewOwner !== null) { localPreviews.clear(); localPreviewBytes = 0; }
  localPreviewOwner = userId;
}
/** Tests. */
export const resetLocalPreviewsForTests = () => { localPreviews.clear(); localPreviewBytes = 0; localPreviewOwner = null; };

/** A message's text without its closing period (so "…: Retry in a moment.." never doubles one). */
export const withoutPeriod = (text: string) => text.replace(/[.\s]+$/u, "");

/** The upload size limit the server enforces (`uploadLimitBytes` in the bootstrap), or null before it is known. */
let uploadLimitBytes: number | null = null;
export const setUploadLimit = (bytes: number | null | undefined) => { uploadLimitBytes = typeof bytes === "number" && bytes > 0 ? bytes : null; };
export const uploadLimit = () => uploadLimitBytes;
