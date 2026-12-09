import { useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import { Smile } from "lucide-react";
import { LazyEmojiPickerPanel, preloadEmojiPicker } from "./emojiPickerLazy";
import { emojiRuntimeIfLoaded } from "./emojiData";
import { useSheet } from "./Listbox";
import "./emojiSuggest.css";

/**
 * A comment box's emoji button (docs/plan/EMOJI.md D1409): opens the picker in insert mode and puts
 * the pick at the textarea's caret (replacing a selection), then gives the textarea its focus and caret
 * back. Closing without a pick restores the caret where it was. Focus goes back at once, in the same
 * event, so a key typed right after lands in the textarea (EMOJI QA Q6). A pick that would take the
 * text past the textarea's `maxLength` is refused (review R7).
 */
export function EmojiInsertButton({ textareaRef, value, onValueChange, disabled = false, className = "icon-button", throughInput = false }: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  /** The button's look, to match its neighbours ("icon-button", or "secondary-button task-small-button"). */
  className?: string;
  /**
   * D1733: insert into the box's own text, as typing does (its native value and an input event), not
   * into `value`: for a box whose text is not its value (MentionTextarea's friendlyMentions).
   */
  throughInput?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const sheet = useSheet("auto");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLSpanElement>(null);
  // The textarea's selection when the picker opened (focus moves into the picker).
  const selection = useRef({ start: 0, end: 0 });
  // The caret to set once React has written the value a pick produced.
  const caretAfter = useRef<number | null>(null);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (caretAfter.current === null || !textarea) return;
    const caret = caretAfter.current;
    caretAfter.current = null;
    textarea.setSelectionRange(caret, caret);
  }, [value, textareaRef]);

  /** Focus back in the textarea now; its caret where it was, or (after a pick) once the new value is written. */
  const restore = (caret?: number) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    if (caret === undefined) textarea.setSelectionRange(selection.current.start, selection.current.end);
    else caretAfter.current = caret;
  };
  const toggle = () => {
    if (open) { setOpen(false); restore(); return; }
    const textarea = textareaRef.current;
    const end = throughInput && textarea ? textarea.value.length : value.length;
    selection.current = textarea ? { start: Math.min(textarea.selectionStart, end), end: Math.min(textarea.selectionEnd, end) } : { start: end, end };
    preloadEmojiPicker();
    setOpen(true);
  };
  const insert = (glyph: string) => {
    // A pick comes from the loaded catalog, so the emoji chunk is here (review R7: refused whole past maxLength).
    const textarea = textareaRef.current;
    const next = emojiRuntimeIfLoaded()?.insertWithin(throughInput && textarea ? textarea.value : value, selection.current.start, selection.current.end, glyph, textarea?.maxLength);
    if (!next) { restore(); return; }
    if (throughInput && textarea) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, next.text);
      textarea.setSelectionRange(next.caret, next.caret);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      restore(next.caret);
      return;
    }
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
    {open && <LazyEmojiPickerPanel insert sheet={sheet} anchorRef={buttonRef} containerRef={containerRef} title="Insert emoji"
      onPick={insert} onClose={() => setOpen(false)} returnFocus={() => restore()} />}
  </span>;
}
