import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { FolderOpen, Paperclip, Upload } from "lucide-react";
import type { DocumentSummary } from "../types";
import { softImport } from "../chunkReload";
import { isImageMime, nameParts, withoutPeriod, type QueuedFile } from "./attachModel";
import type { AttachEngine } from "./attachEngine";
import { Menu } from "./Menu";
import { onIntent, warmLater } from "./lazyPart";

/** Files › "From Files" (the attach kit's picker of your own files), loaded when first opened. */
const FromFilesSheet = lazy(() => import("../ui/attachments/AttachSheet").then((module) => ({ default: module.FromFilesSheet })));

/**
 * The composer's files (docs/plan/MESSAGES.md §8.2, D1553): a queue of uploads (each through the attach
 * kit's `POST /api/files?attachTo=message`, with progress, abort and an idempotent retry) and documents
 * picked from Files; chips above the textarea; the attach menu. Nothing here is kept in the draft: a
 * reload drops pending files (drafts keep text only).
 *
 * Review C A1: uploads go through the tab's one line (`messageUploads`, at most 3 at once across every
 * composer, as the server allows per person); the rest wait as "Waiting…" chips, and a busy answer
 * (429) is retried by itself after a growing wait instead of showing as a failure. A file over the
 * server's size limit is refused before any byte is sent (Remove only: a Retry cannot fix it).
 *
 * MSG-G (D1608, the chunk budget): the upload work itself is its own part (attachEngine.ts), fetched at
 * idle and when a composer takes focus; files given before it is in are handed to it in order.
 */

let engineImport: () => Promise<typeof import("./attachEngine")> = () => import("./attachEngine");
let engineModule: Promise<typeof import("./attachEngine")> | null = null;
export const loadAttachEngine = () => engineModule ??= softImport("attachengine", engineImport).catch((reason: unknown) => { engineModule = null; throw reason; });
/** Tests: a slower (or failing) engine import; null puts the real one back. Forgets what was loaded either way. */
export const setAttachEngineImportForTests = (load: typeof engineImport | null) => { engineImport = load ?? (() => import("./attachEngine")); engineModule = null; };
warmLater(() => loadAttachEngine().catch(() => undefined));
onIntent("composer", () => loadAttachEngine().catch(() => undefined));

export type AttachQueue = ReturnType<typeof useAttachQueue>;

export function useAttachQueue({ canAttach, role }: { canAttach: boolean; role?: string | null }) {
  const [queue, setQueue] = useState<QueuedFile[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const live = useRef(true);
  const rules = useRef({ canAttach, role });
  rules.current = { canAttach, role };
  const engine = useRef<AttachEngine | null>(null);
  /** Review G (D1609): the place files are given for; another conversation or thread in this composer (`reset`) moves it on. */
  const generation = useRef(0);
  /** Files given while the engine loads, not yet handed to it: Send waits for them (the "Uploading" state). */
  const [handing, setHanding] = useState(0);
  /**
   * Hands work to the engine: at once when it is in, else in order once it is. A file belongs to the place
   * it was given: when the composer moved to another conversation or thread meanwhile, it is dropped.
   */
  const withEngine = useCallback((work: (engine: AttachEngine) => void, count = 1) => {
    if (engine.current) { work(engine.current); return; }
    const given = generation.current;
    setHanding((value) => value + count);
    // (a reset already zeroed the count for the place it left)
    const handed = () => { if (live.current && given === generation.current) setHanding((value) => Math.max(0, value - count)); };
    loadAttachEngine().then((module) => {
      handed();
      if (!live.current || given !== generation.current) return;
      engine.current ??= module.createAttachEngine({
        queue: () => queueRef.current,
        setQueue: (next) => { queueRef.current = next; setQueue(next); },
        update: (change) => {
          if (!live.current) return;
          setQueue((current) => { const next = change(current); queueRef.current = next; return next; });
        },
        setNotice, live: () => live.current, rules: () => rules.current
      });
      work(engine.current);
    }, () => { handed(); if (live.current && given === generation.current) setNotice("Files couldn't be attached. Try again"); });
  }, []);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; engine.current?.stop(); };
  }, []);

  /** Files from the system picker, a paste or a drop. */
  const addFiles = useCallback((files: readonly File[]) => { const list = [...files]; withEngine((work) => work.addFiles(list), list.length); }, [withEngine]);
  /** A document picked from Files (asked about first when it is outside your Attachments folder). */
  const addDocument = useCallback((document: DocumentSummary, confirmed: boolean) => withEngine((work) => work.addDocument(document, confirmed)), [withEngine]);
  const remove = useCallback((key: string) => engine.current?.remove(key), []);
  const retry = useCallback((key: string) => engine.current?.retry(key), []);

  /** After a send (the previews of sent images stay remembered for the sent message). */
  const clear = useCallback(() => {
    engine.current?.forget();
    setNotice(null);
    queueRef.current = [];
    setQueue([]);
  }, []);

  /** Another conversation in the same composer: pending uploads stop. */
  const reset = useCallback(() => {
    generation.current += 1;
    setHanding(0);
    engine.current?.stop();
    clear();
  }, [clear]);

  /** Posting ended here (archived, read-only): pending files go, with a quiet note when there were any. */
  const drop = useCallback((note: string) => {
    const had = queueRef.current.length > 0;
    reset();
    if (had) setNotice(note);
  }, [reset]);

  return { queue, handing, notice, setNotice, addFiles, addDocument, remove, retry, clear, reset, drop };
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

/** The attach model's helpers the chips use (handed to ComposerParts, which imports nothing of the Messages chunk). */
export const chipHelpers = { isImageMime, nameParts, withoutPeriod };
export type ChipHelpers = typeof chipHelpers;
