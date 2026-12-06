import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, FolderOpen, Paperclip, RotateCcw, Upload, X } from "lucide-react";
import type { DocumentSummary } from "../types";
import { formatBytes } from "../files/filesApi";
import { kindIcon } from "../files/format";
import { uploadForHost } from "../ui/attachments/uploadForHost";
import { addToQueue, isImageMime, nameParts, patchQueued, rememberLocalPreview, removeFromQueue, retryQueued, type QueuedFile } from "./attachModel";
import { Menu } from "./Menu";

/** Files › "From Files" (the attach kit's picker of your own files), loaded when first opened. */
const FromFilesSheet = lazy(() => import("../ui/attachments/AttachSheet").then((module) => ({ default: module.FromFilesSheet })));

/**
 * The composer's files (docs/plan/MESSAGES.md §8.2, D1553): a queue of uploads (each through the attach
 * kit's `POST /api/files?attachTo=message`, with progress, abort and an idempotent retry) and documents
 * picked from Files; chips above the textarea; the attach menu. Nothing here is kept in the draft: a
 * reload drops pending files (drafts keep text only).
 */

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

export type AttachQueue = ReturnType<typeof useAttachQueue>;

export function useAttachQueue({ canAttach }: { canAttach: boolean }) {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const sources = useRef(new Map<string, File>());
  /** One idempotency key per queued upload (a retry reuses it, so the file is never stored twice). */
  const keys = useRef(new Map<string, string>());
  const controllers = useRef(new Map<string, AbortController>());
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; for (const controller of controllers.current.values()) controller.abort(); }; }, []);

  const update = useCallback((change: (current: QueuedFile[]) => QueuedFile[]) => {
    if (!live.current) return;
    setQueue((current) => { const next = change(current); queueRef.current = next; return next; });
  }, []);

  const upload = useCallback((key: string) => {
    const file = sources.current.get(key);
    if (!file) return;
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    uploadForHost(file, "message", {
      signal: controller.signal, idempotencyKey: keys.current.get(key),
      onProgress: (loaded, total) => update((current) => patchQueued(current, key, { progress: total ? Math.min(0.99, loaded / total) : 0 }))
    }).then((result) => {
      controllers.current.delete(key);
      const item = queueRef.current.find((entry) => entry.key === key);
      if (item?.previewUrl) rememberLocalPreview(result.document.id, item.previewUrl);
      update((current) => patchQueued(current, key, { status: "done", progress: 1, documentId: result.document.id, size: result.document.size_bytes || file.size, mime: result.document.mime_type || file.type }));
    }, (reason: unknown) => {
      controllers.current.delete(key);
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      const status = (reason as { status?: number }).status;
      const text = status === 403 ? "Your role can't attach files here." : reason instanceof Error && reason.message ? reason.message : "Upload failed";
      update((current) => patchQueued(current, key, { status: "failed", error: text }));
    });
  }, [update]);

  /** Files from the system picker, a paste or a drop. */
  const addFiles = useCallback((files: readonly File[]) => {
    setNotice(null);
    const result = addToQueue(queueRef.current, files, (file) => {
      const key = newKey();
      sources.current.set(key, file);
      keys.current.set(key, typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `${Date.now().toString(16)}-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, "0")}`);
      return { key, name: file.name || "Pasted file", size: file.size, mime: file.type || "application/octet-stream", status: "uploading", progress: 0, documentId: null, error: null,
        previewUrl: null, width: null, height: null, confirmed: false, source: "upload" };
    }, canAttach);
    if (result.refused) setNotice(result.refused);
    if (!result.added.length) return;
    queueRef.current = result.queue;
    setQueue(result.queue);
    for (const item of result.added) {
      upload(item.key);
      const file = sources.current.get(item.key);
      if (!file || !isImageMime(file.type)) continue;
      void dataUrl(file).then(async (url) => {
        if (!url) return;
        const size = await measure(url);
        update((current) => patchQueued(current, item.key, { previewUrl: url, ...(size ?? {}) }));
        // Uploaded before the preview was read: the sent message still shows these bytes at once.
        const done = queueRef.current.find((entry) => entry.key === item.key)?.documentId;
        if (done) rememberLocalPreview(done, url);
      });
    }
  }, [canAttach, upload, update]);

  /** A document picked from Files (asked about first when it is outside your Attachments folder). */
  const addDocument = useCallback((document: DocumentSummary, confirmed: boolean) => {
    setNotice(null);
    if (queueRef.current.some((item) => item.documentId === document.id)) return;
    const result = addToQueue(queueRef.current, [document], () => ({
      key: newKey(), name: document.name, size: document.size_bytes, mime: document.mime_type, status: "done", progress: 1, documentId: document.id, error: null,
      previewUrl: null, width: null, height: null, confirmed, source: "files"
    }), canAttach);
    if (result.refused) setNotice(result.refused);
    queueRef.current = result.queue;
    setQueue(result.queue);
  }, [canAttach]);

  const remove = useCallback((key: string) => {
    controllers.current.get(key)?.abort();
    controllers.current.delete(key);
    sources.current.delete(key);
    keys.current.delete(key);
    setNotice(null);
    update((current) => removeFromQueue(current, key));
  }, [update]);

  const retry = useCallback((key: string) => {
    update((current) => retryQueued(current, key));
    upload(key);
  }, [update, upload]);

  /** After a send (the previews of sent images stay remembered for the sent message). */
  const clear = useCallback(() => {
    sources.current.clear();
    keys.current.clear();
    controllers.current.clear();
    setNotice(null);
    update(() => []);
  }, [update]);

  /** Another conversation in the same composer: pending uploads stop. */
  const reset = useCallback(() => {
    for (const controller of controllers.current.values()) controller.abort();
    clear();
  }, [clear]);

  return { queue, notice, setNotice, addFiles, addDocument, remove, retry, clear, reset };
}

/** The pending files as chips above the textarea: thumbnail or icon, name, size or progress, Retry, remove (keyboard reachable). */
export function FileChips({ files }: { files: AttachQueue }) {
  if (!files.queue.length && !files.notice) return null;
  // A failed upload's reason in full under the chips (the chip itself is narrow on a phone).
  const failed = files.queue.find((item) => item.status === "failed");
  return <div className="msg-chips-wrap">
    {files.queue.length > 0 && <ul className="msg-chips" aria-label="Files to send">
      {files.queue.map((item) => {
        const Icon = kindIcon(isImageMime(item.mime) ? "image" : "none");
        const { stem, ext } = nameParts(item.name);
        const percent = Math.round(item.progress * 100);
        return <li key={item.key} className={`msg-chip msg-chip-${item.status}`}>
          <span className="msg-chip-thumb" aria-hidden="true">{item.previewUrl ? <img src={item.previewUrl} alt="" draggable={false} /> : <Icon />}</span>
          <span className="msg-chip-text">
            <span className="msg-chip-name" title={item.name}><span className="msg-file-stem">{stem}</span>{ext && <span className="msg-file-ext">{ext}</span>}</span>
            <span className="msg-chip-meta" role={item.status === "failed" ? "alert" : undefined}>
              {item.status === "uploading" ? <><span className="msg-chip-bar" aria-hidden="true"><span style={{ width: `${percent}%` }} /></span><span>{percent}%</span></>
                : item.status === "failed" ? <><CircleAlert aria-hidden="true" /><span title={item.error ?? undefined}>Not uploaded</span></>
                  : <span>{formatBytes(item.size)}</span>}
            </span>
          </span>
          {item.status === "failed" && <button type="button" className="msg-chip-button" aria-label={`Retry ${item.name}`} title="Retry" onClick={() => files.retry(item.key)}><RotateCcw /></button>}
          <button type="button" className="msg-chip-button" aria-label={`Remove ${item.name}`} title="Remove" onClick={() => files.remove(item.key)}><X /></button>
        </li>;
      })}
    </ul>}
    {!files.notice && failed && <p className="msg-chips-notice msg-chips-failed" role="alert"><CircleAlert aria-hidden="true" /><span>{failed.name} did not upload: {failed.error ?? "Upload failed"}. Retry it or remove it.</span></p>}
    {files.notice && <p className="msg-chips-notice" role="status"><CircleAlert aria-hidden="true" /><span>{files.notice}</span>
      <button type="button" className="msg-chip-button msg-notice-close" aria-label="Dismiss" onClick={() => files.setNotice(null)}><X /></button></p>}
  </div>;
}

/** The composer's attach button: "Upload from computer" (the system picker) or "From Files". */
export function AttachButton({ files }: { files: AttachQueue }) {
  const input = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  return <>
    <Menu label="Attach files" icon={Paperclip} buttonClassName="msg-composer-tool" placement="above" className="msg-attach-menu" items={[
      { id: "upload", label: "Upload from computer", icon: Upload, onSelect: () => input.current?.click() },
      { id: "files", label: "From Files", icon: FolderOpen, onSelect: () => setPicking(true) }
    ]} />
    <input ref={input} className="msg-file-input" type="file" multiple tabIndex={-1} aria-hidden="true" onChange={(event) => {
      const chosen = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      if (chosen.length) files.addFiles(chosen);
    }} />
    {picking && <Suspense fallback={null}><FromFilesSheet hostNoun="conversation" onClose={() => setPicking(false)} onPick={(document, options) => { setPicking(false); files.addDocument(document, options.confirmed); }} /></Suspense>}
  </>;
}
