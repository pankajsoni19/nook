import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { ModalDialog } from "../../files/Dialog";
import { PreviewBody } from "../../files/FilePreview";
import { contentUrl, getFile } from "../../files/filesApi";
import type { DocumentSummary } from "../../types";
import { useHistoryDialogGuard } from "../useHistoryDialogGuard";
import "./attachments.css";
import { FormError } from "../FormError";

/**
 * Opens one attachment in a sheet instead of a new tab (D398, §4.3): the Files preview stage (image,
 * PDF, text, audio, video) through the same content route and CSP, plus Download. One history layer:
 * Back closes it. The document is read as the viewer, so an attachment they lost access to says so.
 */
export function AttachmentPreview({ documentId, name, onClose, caption, nav, className }: {
  documentId: string; name: string; onClose: () => void;
  /** Optional (Messages): a line under the actions, such as who sent it and when. */
  caption?: string;
  /** Optional (Messages): previous and next within one set (buttons, and ← / → keys); `position` like "2 of 4". */
  nav?: { position: string; onPrev: (() => void) | null; onNext: (() => void) | null };
  /** Optional: an extra class on the dialog. */
  className?: string;
}) {
  const [document, setDocument] = useState<DocumentSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useHistoryDialogGuard(true, onClose);
  useEffect(() => {
    if (!nav) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "ArrowLeft" && nav.onPrev) { event.preventDefault(); nav.onPrev(); }
      if (event.key === "ArrowRight" && nav.onNext) { event.preventDefault(); nav.onNext(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [nav]);
  useEffect(() => {
    let live = true;
    getFile(documentId)
      .then((result) => { if (live) setDocument(result.document); })
      .catch(() => { if (live) setError("This file is no longer available to you."); });
    return () => { live = false; };
  }, [documentId]);

  return <ModalDialog title={document?.name ?? name} eyebrow="Attachment" onClose={onClose} variant="sheet" className={`attachment-preview${className ? ` ${className}` : ""}`}>
    <div className="attachment-preview-actions">
      <a className="action-button secondary" href={contentUrl(documentId, "attachment")} download><Download aria-hidden="true" />Download</a>
      {nav && <span className="attachment-preview-nav">
        <button type="button" className="icon-button" aria-label="Previous image" title="Previous (←)" disabled={!nav.onPrev} onClick={() => nav.onPrev?.()}><ChevronLeft /></button>
        <span className="attachment-preview-position">{nav.position}</span>
        <button type="button" className="icon-button" aria-label="Next image" title="Next (→)" disabled={!nav.onNext} onClick={() => nav.onNext?.()}><ChevronRight /></button>
      </span>}
    </div>
    {caption && <p className="attachment-preview-caption">{caption}</p>}
    <div className="attachment-preview-body">
      <FormError message={error} />
      {!error && !document && <p className="nook-picker-empty" role="status">Loading…</p>}
      {document && <PreviewBody key={document.id} document={document} />}
    </div>
  </ModalDialog>;
}
