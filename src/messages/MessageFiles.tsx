import { lazy, memo, Suspense, useEffect, useId, useRef, useState } from "react";
import { Download, FileX, X } from "lucide-react";
import type { MessageFile } from "../../shared/messages";
import { formatBytes } from "../files/filesApi";
import { fileKindOf } from "../../shared/fileKinds";
import { FileKindIcon } from "../ui/FileKindIcon";
import { HistoryDialogReopen } from "../ui/useHistoryDialogGuard";
import { imageBox, imageGrid, IMAGE_MAX, IMAGE_MAX_PHONE_WIDTH, isPreviewImage, localPreview, nameParts } from "./attachModel";

/** The app's attachment viewer (Files' preview stage), loaded when first opened. */
const AttachmentPreview = lazy(() => import("../ui/attachments/AttachmentPreview").then((module) => ({ default: module.AttachmentPreview })));

/**
 * A message's files (docs/plan/MESSAGES.md §8.2, D1553): images as previews in boxes sized from the
 * stored width and height (max 360 × 280, 240 wide on phones; several in a tidy grid) on a neutral
 * placeholder, so nothing moves when the bytes arrive; other files as rows (type icon, name with the
 * extension kept, size, Download); a file its uploader removed as a quiet "File removed" row. A click on
 * an image opens the app's viewer (Back closes it on a phone, Escape on a computer) with Download.
 * `pending`: an optimistic row's files (local previews, no Download yet). `onRemove`: the inline edit's ×.
 */
export const MessageFiles = memo(function MessageFiles({ files, pending = false, onRemove, removing, caption }: {
  files: readonly MessageFile[];
  pending?: boolean;
  onRemove?: (file: MessageFile) => void;
  /** Files the edit will remove (struck through until saved). */
  removing?: ReadonlySet<string>;
  /** The viewer's line: who sent it and when (review C). */
  caption?: string;
}) {
  const [viewing, setViewing] = useState<MessageFile | null>(null);
  // The thumbnail that opened the viewer gets focus back when it closes (review C).
  const opener = useRef<HTMLElement | null>(null);
  // While the viewer is open the rows' hover toolbars stay hidden (they sat above its scrim).
  useEffect(() => {
    if (!viewing) return undefined;
    document.body.classList.add("msg-viewing");
    return () => document.body.classList.remove("msg-viewing");
  }, [viewing !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!files.length) return null;
  const images = files.filter(isPreviewImage);
  const at = viewing ? images.findIndex((file) => file.id === viewing.id) : -1;
  const open = (file: MessageFile, from?: HTMLElement) => { if (from) opener.current = from; setViewing(file); };
  const close = () => {
    setViewing(null);
    const target = opener.current;
    window.setTimeout(() => { if (target?.isConnected) target.focus({ preventScroll: true }); }, 0);
  };
  const others = files.filter((file) => !isPreviewImage(file));
  const editing = Boolean(onRemove);
  return <div className={`msg-files${pending ? " msg-files-pending" : ""}`}>
    {images.length > 0 && (editing ? null : <ImageSet images={images} pending={pending} onOpen={open} />)}
    {(editing ? files : others).length > 0 && <ul className="msg-file-rows" aria-label="Files">
      {(editing ? files : others).map((file) => <FileRow key={file.id} file={file} pending={pending} onRemove={onRemove} removing={removing?.has(file.id) ?? false} />)}
    </ul>}
    {/* Back closes the viewer; Forward opens it again (the history stays symmetric). */}
    {viewing && <HistoryDialogReopen.Provider value={() => setViewing(viewing)}><Suspense fallback={null}><AttachmentPreview documentId={viewing.id} name={viewing.name ?? "File"} onClose={close}
      caption={caption} className="msg-viewer"
      nav={at >= 0 && images.length > 1 ? { position: `${at + 1} of ${images.length}`, onPrev: at > 0 ? () => setViewing(images[at - 1]!) : null, onNext: at < images.length - 1 ? () => setViewing(images[at + 1]!) : null } : undefined} /></Suspense></HistoryDialogReopen.Provider>}
  </div>;
});

/** One image in its box, or several in a grid; each a button that opens the viewer. */
function ImageSet({ images, pending, onOpen }: { images: readonly MessageFile[]; pending: boolean; onOpen: (file: MessageFile, from?: HTMLElement) => void }) {
  if (images.length === 1) {
    const file = images[0]!;
    const box = imageBox(file.width, file.height);
    const phone = imageBox(file.width, file.height, { width: IMAGE_MAX_PHONE_WIDTH, height: IMAGE_MAX.height });
    return <div className="msg-image-set msg-image-single">
      <ImageButton file={file} pending={pending} onOpen={onOpen} small={smallerThan(file, box.width, box.height)}
        style={{ "--msg-img-w": `${box.width}px`, "--msg-img-h": `${box.height}px`, "--msg-img-pw": `${phone.width}px`, "--msg-img-ph": `${phone.height}px` } as React.CSSProperties} />
    </div>;
  }
  const grid = imageGrid(images.length);
  const phone = imageGrid(images.length, IMAGE_MAX_PHONE_WIDTH);
  return <div className="msg-image-set msg-image-grid" role="group" aria-label={`${images.length} images`}
    style={{ "--msg-cols": grid.columns, "--msg-cell": `${grid.cell}px`, "--msg-cell-p": `${phone.cell}px` } as React.CSSProperties}>
    {images.map((file) => <ImageButton key={file.id} file={file} pending={pending} onOpen={onOpen} small={smallerThan(file, grid.cell, grid.cell)} />)}
  </div>;
}

/** An image smaller than its box is shown at its own size, centred, never blown up (review C: a 12 px icon in a 178 px cell). */
const smallerThan = (file: MessageFile, width: number, height: number) => Boolean(file.width && file.height && (file.width < width || file.height < height));

function ImageButton({ file, pending, onOpen, style, small = false }: { file: MessageFile; pending: boolean; onOpen: (file: MessageFile, from?: HTMLElement) => void; style?: React.CSSProperties; small?: boolean }) {
  // The bytes this tab uploaded are shown at once (no flash when the sent message replaces the optimistic row).
  const src = localPreview(file.id) ?? file.url;
  const label = `${file.name ?? "Image"}${file.size !== null ? `, ${formatBytes(file.size)}` : ""}`;
  const image = src ? <img src={src} alt="" loading="lazy" decoding="async" draggable={false} /> : null;
  if (pending) return <span className={`msg-image msg-image-pending${small ? " msg-image-small" : ""}`} style={style} role="img" aria-label={`${label}, sending`}>{image}</span>;
  return <button type="button" className={`msg-image${small ? " msg-image-small" : ""}`} style={style} aria-label={`Open ${label}`} aria-haspopup="dialog" title={file.name ?? undefined} onClick={(event) => onOpen(file, event.currentTarget)}>{image}</button>;
}

/** A file row: icon, name (the extension kept when the name is cut), size, Download; or "File removed". */
function FileRow({ file, pending, onRemove, removing }: { file: MessageFile; pending: boolean; onRemove?: (file: MessageFile) => void; removing: boolean }) {
  const nameId = useId();
  if (file.removed) {
    return <li className="msg-file msg-file-removed">
      <span className="msg-file-icon" aria-hidden="true"><FileX /></span>
      <span className="msg-file-text"><span className="msg-file-name"><span className="msg-file-stem">File removed</span></span><span className="msg-file-meta">Its owner deleted it</span></span>
      {onRemove && <RemoveButton file={file} removing={removing} onRemove={onRemove} />}
    </li>;
  }
  const { stem, ext } = nameParts(file.name ?? "File");
  // MSG-H (D1610, D1611): the icon for the file's kind, named for screen readers; a label only (T814).
  return <li className={`msg-file${removing ? " msg-file-removing" : ""}`}>
    <span className="msg-file-icon"><FileKindIcon kind={fileKindOf(file.mime, file.name)} /></span>
    <span className="msg-file-text">
      <span className="msg-file-name" id={nameId} title={file.name ?? undefined}><span className="msg-file-stem">{stem}</span>{ext && <span className="msg-file-ext">{ext}</span>}</span>
      <span className="msg-file-meta">{removing ? "Will be removed" : pending ? "Sending…" : file.size !== null ? formatBytes(file.size) : ""}</span>
    </span>
    {/* MSG-I (D1617): the link is named "Download" and described by the row's name, so reading the row says
        the name once; focusing the link (Tab) says "Download, link, <name>". At 390 the icon-only link keeps its name. */}
    {onRemove ? <RemoveButton file={file} removing={removing} onRemove={onRemove} />
      : !pending && file.downloadUrl && <a className="msg-file-download" href={file.downloadUrl} download aria-label="Download" aria-describedby={nameId} title="Download"><Download aria-hidden="true" /><span aria-hidden="true">Download</span></a>}
  </li>;
}

function RemoveButton({ file, removing, onRemove }: { file: MessageFile; removing: boolean; onRemove: (file: MessageFile) => void }) {
  return <button type="button" className="msg-icon-button msg-file-remove" aria-pressed={removing} aria-label={removing ? `Keep ${file.name ?? "this file"}` : `Remove ${file.name ?? "this file"} from the message`}
    title={removing ? "Keep it" : "Remove from the message"} onClick={() => onRemove(file)}><X /></button>;
}

/** A forwarded message's files that did not travel (D1554): "File not shared" with the name. */
export function NotSharedFiles({ files }: { files: ReadonlyArray<{ name: string }> }) {
  if (!files.length) return null;
  return <ul className="msg-file-rows" aria-label="Files not shared">
    {files.map((file, index) => <li key={`${file.name}-${index}`} className="msg-file msg-file-removed">
      <span className="msg-file-icon" aria-hidden="true"><FileX /></span>
      <span className="msg-file-text"><span className="msg-file-name"><span className="msg-file-stem">File not shared</span></span><span className="msg-file-meta" title={file.name}>{file.name}</span></span>
    </li>)}
  </ul>;
}
