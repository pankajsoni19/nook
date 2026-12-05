import { Suspense, useRef, useState, type FocusEvent, type RefObject } from "react";
import { Smile } from "lucide-react";
import { LazyEmojiPickerPanel, preloadEmojiPicker } from "./emojiPickerLazy";
import { insertAtCaret } from "./emojiTrigger";
import { useSheet } from "./Listbox";
import "./emojiSuggest.css";

/**
 * A comment box's emoji button (docs/plan/EMOJI.md D1409): opens the picker in insert mode and puts
 * the pick at the textarea's caret (replacing a selection), then gives the textarea its focus and caret
 * back. Closing without a pick restores the caret where it was.
 */
export function EmojiInsertButton({ textareaRef, value, onValueChange, disabled = false, className = "icon-button" }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  /** The button's look, to match its neighbours ("icon-button", or "secondary-button task-small-button"). */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const sheet = useSheet("auto");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  // The textarea's selection when the picker opened (focus moves into the picker).
  const selection = useRef({ start: 0, end: 0 });

  const restore = (caret?: number) => {
    // After React writes the new value.
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      if (caret === undefined) textarea.setSelectionRange(selection.current.start, selection.current.end);
      else textarea.setSelectionRange(caret, caret);
    });
  };
  const toggle = () => {
    if (open) { setOpen(false); return; }
    const textarea = textareaRef.current;
    const end = value.length;
    selection.current = textarea ? { start: Math.min(textarea.selectionStart, end), end: Math.min(textarea.selectionEnd, end) } : { start: end, end };
    preloadEmojiPicker();
    setOpen(true);
  };
  const insert = (glyph: string) => {
    const next = insertAtCaret(value, selection.current.start, selection.current.end, glyph);
    onValueChange(next.text);
    restore(next.caret);
  };

  // Desktop: Tab out of the popover closes it (it is not a focus trap), as in EmojiPicker.
  const onBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const next = event.relatedTarget as Node | null;
    if (open && !sheet && next && !containerRef.current?.contains(next)) setOpen(false);
  };
  return <span ref={containerRef} className="emoji-insert" onBlur={onBlur}>
    <button ref={buttonRef} type="button" className={`${className} emoji-insert-button`} disabled={disabled}
      aria-haspopup="dialog" aria-expanded={open} aria-label="Insert emoji" title="Insert emoji" onClick={toggle}>
      <Smile aria-hidden="true" />
    </button>
    {open && <Suspense fallback={null}><LazyEmojiPickerPanel insert sheet={sheet} anchorRef={buttonRef} containerRef={containerRef} title="Insert emoji"
      onPick={insert} onClose={() => setOpen(false)} returnFocus={() => restore()} /></Suspense>}
  </span>;
}
