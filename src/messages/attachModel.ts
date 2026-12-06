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

/** Why nothing more can be attached, or null. `canAttach`: the conversation's `you.canAttach`; `role`: the team role. */
export function attachRefusal(canAttach: boolean, count: number, role?: string | null): string | null {
  if (!canAttach) return `${noAttachText(role)} You can still send text.`;
  if (count >= FILES_MAX) return `That's the most: a message can have ${FILES_MAX} files.`;
  return null;
}

/**
 * Adds files to the queue up to the limit; `refused` says why some (or all) were left out. The caller
 * makes the queued entries (`make`) so keys and previews stay outside this pure function.
 */
export function addToQueue<T>(queue: readonly QueuedFile[], incoming: readonly T[], make: (item: T) => QueuedFile, canAttach: boolean, role?: string | null): { queue: QueuedFile[]; refused: string | null; added: QueuedFile[] } {
  if (!incoming.length) return { queue: [...queue], refused: null, added: [] };
  const first = attachRefusal(canAttach, queue.length, role);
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

/** An upload starting again (Retry): back in line at 0 % (it starts when one of the tab's upload slots is free). */
export const retryQueued = (queue: readonly QueuedFile[], key: string) => patchQueued(queue, key, { status: "waiting", progress: 0, error: null });

/**
 * Whether Send may go, and the reason shown when it may not because of the files: uploads still
 * running, or one that failed (retry or remove it). Text or at least one file is needed.
 */
export function sendGate(queue: readonly QueuedFile[], hasText: boolean): { canSend: boolean; reason: string | null } {
  if (queue.some((item) => item.status === "uploading" || item.status === "waiting")) {
    const left = queue.filter((item) => item.status === "uploading" || item.status === "waiting").length;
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

// ---------------------------------------------------------------- the upload line (review C A1)

/**
 * Uploads at once per person (server/documents.ts allows 3 in progress per person; a 4th is refused
 * with 429). Every composer on the tab (channel, thread, kept panes) shares one line, so ten dropped
 * files go three at a time instead of seven failing.
 */
export const UPLOADS_IN_FLIGHT = 3;
/** A busy answer (429 TOO_MANY_UPLOADS, 503 STORAGE_BUSY) is tried again after these waits, then fails. */
export const UPLOAD_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 8_000] as const;

/** Whether an upload failure is the server being busy (worth an automatic retry), not the file. */
export function busyUpload(reason: unknown): boolean {
  const failure = reason as { status?: unknown; code?: unknown } | null;
  if (!failure || typeof failure !== "object") return false;
  return failure.status === 429 || failure.code === "TOO_MANY_UPLOADS" || failure.code === "STORAGE_BUSY";
}

/** The wait before automatic retry `attempt` (0-based), or null when the retries are used up. */
export const uploadRetryDelay = (attempt: number): number | null => UPLOAD_RETRY_DELAYS_MS[attempt] ?? null;

export type UploadLimiter = {
  /** Queues `start` under `key`; it runs when fewer than the limit are running, in the order queued. Its promise settling frees the slot. */
  run(key: string, start: () => Promise<unknown> | unknown): void;
  /** Takes a waiting upload out of the line (a running one is stopped by aborting it: its promise settles). */
  cancel(key: string): void;
  running(): string[];
  waiting(): string[];
};

/** A first-in, first-out line with at most `max` running. */
export function createUploadLimiter(max: number = UPLOADS_IN_FLIGHT): UploadLimiter {
  const line: Array<{ key: string; start: () => Promise<unknown> | unknown }> = [];
  const active = new Set<string>();
  const pump = () => {
    while (active.size < max && line.length) {
      const next = line.shift()!;
      active.add(next.key);
      let settled = false;
      const done = () => { if (settled) return; settled = true; active.delete(next.key); pump(); };
      let promise: Promise<unknown>;
      try { promise = Promise.resolve(next.start()); } catch { promise = Promise.resolve(); }
      promise.then(done, done);
    }
  };
  return {
    run(key, start) {
      if (active.has(key) || line.some((item) => item.key === key)) return;
      line.push({ key, start });
      pump();
    },
    cancel(key) {
      const at = line.findIndex((item) => item.key === key);
      if (at >= 0) line.splice(at, 1);
    },
    running: () => [...active],
    waiting: () => line.map((item) => item.key)
  };
}

/** The tab's one line for Messages' uploads (every composer). */
export const messageUploads = createUploadLimiter(UPLOADS_IN_FLIGHT);

/** A message's text without its closing period (so "…: Retry in a moment.." never doubles one). */
export const withoutPeriod = (text: string) => text.replace(/[.\s]+$/u, "");

/** The upload size limit the server enforces (`uploadLimitBytes` in the bootstrap), or null before it is known. */
let uploadLimitBytes: number | null = null;
export const setUploadLimit = (bytes: number | null | undefined) => { uploadLimitBytes = typeof bytes === "number" && bytes > 0 ? bytes : null; };
export const uploadLimit = () => uploadLimitBytes;
/** Why a file is refused before it is sent (over the limit), or null. */
export function oversizeText(size: number, limit: number | null, format: (bytes: number) => string): string | null {
  return limit !== null && size > limit ? `Larger than the ${format(limit)} limit` : null;
}
