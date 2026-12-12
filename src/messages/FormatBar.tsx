import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { Bold, Code, Italic, Link, List, ListOrdered, Quote, SquareCode, Strikethrough, X, type LucideIcon } from "lucide-react";
import { applyFormat, FORMAT_LABELS, insertLink, normalizeLinkUrl, shortcutLabel, type FormatKind } from "./formatModel";
import { isMac } from "./formatKeys";

/**
 * The formatting row (docs/plan/MESSAGES.md §8.6, D1561): bold, italic, strikethrough, code, link,
 * bulleted and numbered lists, quote, code block. Each writes Markdown into the UNCONTROLLED textarea
 * through formatModel (the selection kept, focus kept, the draft updated by `write`); the link asks for
 * its address inline and refuses anything but http(s) and mailto. In a narrow box (under 480 px: the
 * phone's, the Threads pane's) the row is two lines of five, never a sideways scroll; 44 px targets on
 * phones (MSG-K, D1623).
 */

const ICONS: Record<FormatKind, LucideIcon> = { bold: Bold, italic: Italic, strike: Strikethrough, code: Code, link: Link, bullet: List, number: ListOrdered, quote: Quote, codeblock: SquareCode };
const ORDER: FormatKind[] = ["bold", "italic", "strike", "code", "link", "bullet", "number", "quote", "codeblock"];

export { isMac };

/** Applies one format to the textarea (not `link`: that asks first). */
export function formatTextarea(element: HTMLTextAreaElement, kind: Exclude<FormatKind, "link">, write: (text: string) => void) {
  const next = applyFormat({ text: element.value, start: element.selectionStart, end: element.selectionEnd }, kind);
  write(next.text);
  element.focus({ preventScroll: true });
  element.setSelectionRange(next.start, next.end);
}

export function FormatBar({ textRef, write, linkRequest, onLinkDone, showBar = true }: {
  /** The row of buttons (false: only the link prompt, asked from the keyboard with the row closed). */
  showBar?: boolean;
  textRef: RefObject<HTMLTextAreaElement | null>;
  write: (text: string) => void;
  /** Changes when Ctrl/⌘+K asks for a link from the keyboard. */
  linkRequest: number;
  onLinkDone?: () => void;
}) {
  const [asking, setAsking] = useState<{ start: number; end: number } | null>(null);
  const mac = isMac();
  const openLink = () => {
    const element = textRef.current;
    if (!element) return;
    setAsking({ start: element.selectionStart, end: element.selectionEnd });
  };
  // Mounted for a keyboard link request (the row closed): that request counts (review C: Ctrl+Shift+U with the row closed).
  const seen = useRef(showBar ? linkRequest : 0);
  useEffect(() => { if (linkRequest !== seen.current) { seen.current = linkRequest; openLink(); } }, [linkRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = (kind: FormatKind) => {
    const element = textRef.current;
    if (!element) return;
    if (kind === "link") { openLink(); return; }
    formatTextarea(element, kind, write);
  };
  if (!showBar && !asking) return null;
  return <div className="msg-format-wrap">
    {showBar && <div className="msg-format-bar" role="toolbar" aria-label="Formatting">
      {ORDER.map((kind) => {
        const Icon = ICONS[kind];
        const keys = shortcutLabel(kind, mac);
        return <button key={kind} type="button" className="msg-format-button" aria-label={FORMAT_LABELS[kind]} title={keys ? `${FORMAT_LABELS[kind]} (${keys})` : FORMAT_LABELS[kind]}
          onMouseDown={(event) => event.preventDefault()} onClick={() => run(kind)}><Icon aria-hidden="true" /></button>;
      })}
    </div>}
    {asking && <LinkPrompt onCancel={() => { setAsking(null); onLinkDone?.(); restore(textRef.current, asking); }} onDone={(url) => {
      const element = textRef.current;
      setAsking(null);
      onLinkDone?.();
      if (!element) return;
      const next = insertLink({ text: element.value, start: asking.start, end: asking.end }, url);
      write(next.text);
      element.focus({ preventScroll: true });
      element.setSelectionRange(next.start, next.end);
    }} />}
  </div>;
}

const restore = (element: HTMLTextAreaElement | null, selection: { start: number; end: number }) => {
  if (!element) return;
  element.focus({ preventScroll: true });
  element.setSelectionRange(selection.start, selection.end);
};

/** The link's address, asked inline under the row: Enter adds it, Escape goes back to the text. */
function LinkPrompt({ onDone, onCancel }: { onDone: (url: string) => void; onCancel: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  const submit = () => {
    const result = normalizeLinkUrl(input.current?.value ?? "");
    if (!result.url) { setProblem(result.problem); input.current?.focus(); return; }
    onDone(result.url);
  };
  return <div className="msg-link-prompt" role="group" aria-label="Add a link">
    <label htmlFor={id} className="msg-sr-only">Link address</label>
    <input ref={input} id={id} type="url" inputMode="url" placeholder="Paste or type a link (https://…)" autoComplete="off" spellCheck={false} aria-invalid={problem ? true : undefined}
      aria-describedby={problem ? `${id}-problem` : undefined}
      onChange={() => { if (problem) setProblem(null); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); submit(); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
      }} />
    <button type="button" className="msg-button msg-button-primary" onClick={submit}>Add link</button>
    <button type="button" className="msg-icon-button" aria-label="Cancel link" title="Cancel" onClick={onCancel}><X /></button>
    {problem && <p id={`${id}-problem`} className="msg-link-problem" role="alert">{problem}</p>}
  </div>;
}
