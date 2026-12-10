import type { DocumentSummary } from "../types";
import { formatBytes } from "../files/filesApi";
import { uploadForHost } from "../ui/attachments/uploadForHost";
import { forgetLocalPreview, isImageMime, rememberLocalPreview, uploadLimit, withoutPeriod, type QueuedFile } from "./attachModel";
import { addToQueue, busyUpload, messageUploads, oversizeText, patchQueued, removeFromQueue, retryQueued, uploadRetryDelay } from "./attachQueueModel";
import { discardUpload } from "./api";

/**
 * MSG-G (D1608, the chunk budget): the composer's upload work (the queue's line, progress, retries,
 * previews), loaded outside the Messages chunk the first time a file is attached, pasted or dropped, and
 * fetched ahead at idle and when a composer takes focus. `useAttachQueue` (ComposerFiles) keeps the
 * queue's state and hands every change to this engine; files given before it is in are handed over in
 * order once it is (nothing is dropped).
 */

/** What the engine needs from its composer: the queue (read and changed), the notice, the rules. */
export type AttachHost = {
  queue: () => QueuedFile[];
  /** Sets the queue at once (the host's state and its ref). */
  setQueue: (next: QueuedFile[]) => void;
  /** Changes the queue while the composer is on screen (nothing after it is gone). */
  update: (change: (current: QueuedFile[]) => QueuedFile[]) => void;
  setNotice: (text: string | null) => void;
  live: () => boolean;
  rules: () => { canAttach: boolean; role?: string | null };
};

let sequence = 0;
const newKey = () => { sequence += 1; return `f${Date.now().toString(36)}-${sequence}`; };

/** Previews are read as data URLs: the app's CSP allows `img-src 'self' data:` (never `blob:`). Large images get none until sent. */
export const PREVIEW_MAX_BYTES = 6 * 1024 * 1024;
function dataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof FileReader === "undefined" || file.size > PREVIEW_MAX_BYTES) { resolve(null); return; }
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/** An image's natural size, read locally (the optimistic row's box; the server reads its own from the bytes). */
function measure(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") { resolve(null); return; }
    const image = new Image();
    image.onload = () => resolve(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : null);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

export type AttachEngine = ReturnType<typeof createAttachEngine>;

export function createAttachEngine(host: AttachHost) {
  const sources = new Map<string, File>();
  /** One idempotency key per queued upload (a retry reuses it, so the file is never stored twice). */
  const keys = new Map<string, string>();
  const controllers = new Map<string, AbortController>();
  /** Automatic retries after a busy answer: how many so far, and the timer of the next one. */
  const attempts = new Map<string, number>();
  const timers = new Map<string, number>();
  const { update } = host;

  /** Stops everything one upload has going: out of the line, its request aborted, its retry timer cleared. */
  const halt = (key: string) => {
    messageUploads.cancel(key);
    controllers.get(key)?.abort();
    controllers.delete(key);
    const timer = timers.get(key);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.delete(key);
  };

  /** Puts an upload in the tab's line; it starts (and shows its progress) when a slot is free. */
  const upload = (key: string) => {
    if (!sources.has(key)) return;
    messageUploads.run(key, () => {
      const file = sources.get(key);
      // Removed while it waited: nothing to send (the slot frees at once).
      if (!file || !host.live()) return undefined;
      const controller = new AbortController();
      controllers.get(key)?.abort();
      controllers.set(key, controller);
      update((current) => patchQueued(current, key, { status: "uploading", progress: 0 }));
      return uploadForHost(file, "message", {
        signal: controller.signal, idempotencyKey: keys.get(key),
        onProgress: (loaded, total) => { if (sources.has(key)) update((current) => patchQueued(current, key, { progress: total ? Math.min(0.99, loaded / total) : 0 })); }
      }).then((result) => {
        if (controllers.get(key) === controller) controllers.delete(key);
        // Removed meanwhile (review C gap: a late success after Remove): the chip stays gone.
        if (!sources.has(key)) return;
        attempts.delete(key);
        const item = host.queue().find((entry) => entry.key === key);
        if (item?.previewUrl) rememberLocalPreview(result.document.id, item.previewUrl);
        update((current) => patchQueued(current, key, { status: "done", progress: 1, documentId: result.document.id, size: result.document.size_bytes || file.size, mime: result.document.mime_type || file.type }));
      }, (reason: unknown) => {
        if (controllers.get(key) === controller) controllers.delete(key);
        if (reason instanceof DOMException && reason.name === "AbortError") return;
        if (!sources.has(key)) return;
        const attempt = attempts.get(key) ?? 0;
        const delay = busyUpload(reason) ? uploadRetryDelay(attempt) : null;
        if (delay !== null) {
          // The server is busy (its per-person limit, other tabs, storage): wait, then queue again.
          attempts.set(key, attempt + 1);
          update((current) => patchQueued(current, key, { status: "waiting", progress: 0 }));
          timers.set(key, window.setTimeout(() => { timers.delete(key); upload(key); }, delay));
          return;
        }
        attempts.delete(key);
        const status = (reason as { status?: number }).status;
        const text = status === 403 ? "You can't attach files here" : reason instanceof Error && reason.message ? withoutPeriod(reason.message) : "Upload failed";
        update((current) => patchQueued(current, key, { status: "failed", error: text, final: status === 413 || status === 403 }));
      });
    });
  };

  /** Files from the system picker, a paste or a drop. */
  const addFiles = (files: readonly File[]) => {
    host.setNotice(null);
    const { canAttach, role } = host.rules();
    const result = addToQueue(host.queue(), files, (file) => {
      const key = newKey();
      // Over the server's size limit: refused here, before any byte is sent (Remove only).
      const tooLarge = oversizeText(file.size, uploadLimit(), formatBytes);
      if (!tooLarge) {
        sources.set(key, file);
        keys.set(key, typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(16)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`);
      }
      return { key, name: file.name || "Pasted file", size: file.size, mime: file.type || "application/octet-stream", status: tooLarge ? "failed" : "waiting", progress: 0, documentId: null, error: tooLarge,
        previewUrl: null, width: null, height: null, confirmed: false, source: "upload", final: Boolean(tooLarge) };
    }, canAttach, role);
    if (result.refused) host.setNotice(result.refused);
    if (!result.added.length) return;
    host.setQueue(result.queue);
    for (const item of result.added) {
      if (item.status === "failed") continue;
      upload(item.key);
      const file = sources.get(item.key);
      if (!file || !isImageMime(file.type)) continue;
      void dataUrl(file).then(async (url) => {
        if (!url) return;
        const size = await measure(url);
        // Removed while it was being read: the preview is not kept.
        if (!sources.has(item.key)) return;
        update((current) => patchQueued(current, item.key, { previewUrl: url, ...(size ?? {}) }));
        // Uploaded before the preview was read: the sent message still shows these bytes at once.
        const done = host.queue().find((entry) => entry.key === item.key)?.documentId;
        if (done) rememberLocalPreview(done, url);
      });
    }
  };

  /** A document picked from Files (asked about first when it is outside your Attachments folder). */
  const addDocument = (document: DocumentSummary, confirmed: boolean) => {
    host.setNotice(null);
    if (host.queue().some((item) => item.documentId === document.id)) return;
    const { canAttach, role } = host.rules();
    const result = addToQueue(host.queue(), [document], () => ({
      key: newKey(), name: document.name, size: document.size_bytes, mime: document.mime_type, status: "done", progress: 1, documentId: document.id, error: null,
      previewUrl: null, width: null, height: null, confirmed, source: "files"
    }), canAttach, role);
    if (result.refused) host.setNotice(result.refused);
    host.setQueue(result.queue);
  };

  const remove = (key: string) => {
    halt(key);
    const item = host.queue().find((entry) => entry.key === key);
    // A removed upload's local preview goes too (B7); a picked Files document never had one.
    if (item?.source === "upload" && item.documentId) {
      forgetLocalPreview(item.documentId);
      discardUpload(item.documentId);
    }
    sources.delete(key);
    keys.delete(key);
    attempts.delete(key);
    host.setNotice(null);
    update((current) => removeFromQueue(current, key));
  };

  const retry = (key: string) => {
    if (!sources.has(key)) return;
    attempts.delete(key);
    update((current) => retryQueued(current, key));
    upload(key);
  };

  /** Forgets every upload (after a send: the previews of sent images stay remembered for the sent message). */
  const forget = () => {
    for (const timer of timers.values()) window.clearTimeout(timer);
    timers.clear();
    sources.clear();
    keys.clear();
    controllers.clear();
    attempts.clear();
  };

  /** Another conversation, posting ended, or the composer is gone: pending uploads stop. */
  const stop = () => { for (const key of [...sources.keys()]) halt(key); forget(); };

  return { addFiles, addDocument, remove, retry, forget, stop };
}
