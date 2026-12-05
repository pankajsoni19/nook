import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { loadEmojiRuntime, useEmojiRuntime } from "./emojiData";
import { emojiOptionId, findCompletedShortcode, findEmojiTrigger, insertAtCaret, insideTextareaCode, type EmojiTrigger } from "./emojiTrigger";
import type { EmojiSuggestRow } from "./EmojiSuggestList";
import { useIsPhone } from "./Listbox";
import { mentionKeyAction } from "./mentions/mentionModel";
import { caretRect, popoverPlace } from "./mentions/MentionTextarea";

/**
 * `:shortcode` autocomplete and `:name:` conversion for a `<textarea>` (docs/plan/EMOJI.md D1406–D1408,
 * D1413). MentionTextarea uses it, so every comment box and note field built on it has both; any other
 * textarea can adopt it the same way.
 *
 * The list never takes focus: the textarea keeps it and points at the active row. ↑/↓ move, Enter or
 * Tab pick, Escape closes only the list (that ":" stays closed until a new one is typed), and the
 * mouse works. Nothing happens inside Markdown code, during IME composition, or in a read-only field.
 */

type Options = {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValueChange: (value: string) => void;
  /** Where another picker's trigger starts (the @mention one): the nearer trigger to the caret wins. */
  competingStart?: number | null;
};

export type EmojiTextarea = {
  open: boolean;
  /** The ":query" at the caret, whether or not anything matches. */
  trigger: EmojiTrigger | null;
  /** For the textarea: `aria-controls` and `aria-activedescendant` while the list is open. */
  listId: string;
  activeId: string | undefined;
  /** From the textarea's onChange: the text to keep (with a typed `:name:` converted). */
  change: (event: ChangeEvent<HTMLTextAreaElement>) => string;
  /** From onSelect (caret moves). */
  read: (text: string) => void;
  /** From onKeyDown: true when the list used the key (the host must not). */
  keyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  close: () => void;
  list: ReactNode;
};

const usable = (element: HTMLTextAreaElement | null): element is HTMLTextAreaElement =>
  element !== null && !element.readOnly && !element.disabled && element.selectionStart === element.selectionEnd;

export function useEmojiTextarea({ ref, value, onValueChange, competingStart = null }: Options): EmojiTextarea {
  const listId = useId();
  const phone = useIsPhone();
  const runtime = useEmojiRuntime(false);
  const [trigger, setTrigger] = useState<EmojiTrigger | null>(null);
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  // A ":" the person closed with Escape stays closed until they type a new one.
  const dismissed = useRef<number | null>(null);
  const caretAfter = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const read = useCallback((text: string) => {
    const element = ref.current;
    if (!usable(element)) { setTrigger(null); return; }
    const caret = element.selectionStart;
    // D1412: a ":" that could start a shortcode starts loading the catalog.
    if (findEmojiTrigger(text, caret, 0) && !insideTextareaCode(text, caret)) loadEmojiRuntime().catch(() => undefined);
    const found = findEmojiTrigger(text, caret);
    const next = found && !insideTextareaCode(text, found.start) && found.start !== dismissed.current ? found : null;
    if (!found) dismissed.current = null;
    setTrigger((current) => current && next && current.start === next.start && current.query === next.query ? current : next);
  }, [ref]);

  const rows = useMemo<EmojiSuggestRow[]>(() => {
    if (!runtime || !trigger) return [];
    return runtime.suggestRows(trigger.query, phone);
  }, [runtime, trigger, phone]);

  const open = trigger !== null && rows.length > 0 && (competingStart === null || trigger.start > competingStart);
  useEffect(() => { setActive(0); }, [trigger?.start, trigger?.query]);

  // The caret after a pick or a conversion, once React has written the new value.
  useLayoutEffect(() => {
    const element = ref.current;
    if (caretAfter.current === null || !element) return;
    const caret = caretAfter.current;
    caretAfter.current = null;
    element.setSelectionRange(caret, caret);
  }, [value, ref]);

  const write = (text: string, caret: number, glyph: string) => {
    runtime?.rememberEmoji(glyph);
    caretAfter.current = caret;
    onValueChange(text);
  };

  const pick = (row: EmojiSuggestRow) => {
    const element = ref.current;
    if (!element || !trigger) return;
    const next = insertAtCaret(value, trigger.start, element.selectionStart, row.glyph);
    setTrigger(null);
    write(next.text, next.caret, row.glyph);
    element.focus();
  };

  const change = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const text = event.target.value;
    const native = event.nativeEvent as InputEvent;
    const element = event.target;
    // D1407: only a typed closing colon converts; never a paste, a drop, an undo, or IME composition.
    const typed = !native.isComposing && !/^(insertFrom|history|delete)/.test(native.inputType ?? "") && text.length === value.length + 1;
    if (typed && runtime && usable(element) && !insideTextareaCode(text, element.selectionStart - 1)) {
      const done = findCompletedShortcode(text, element.selectionStart, runtime.isShortcode);
      const glyph = done && runtime.shortcodeGlyph(done.shortcode);
      if (done && glyph) {
        const next = insertAtCaret(text, done.start, done.end, glyph);
        setTrigger(null);
        runtime.rememberEmoji(glyph);
        caretAfter.current = next.caret;
        return next.text;
      }
    }
    if (native.isComposing) setTrigger(null);
    else read(text);
    return text;
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!open || event.nativeEvent.isComposing) return false;
    const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
    if (!action) return false;
    event.preventDefault();
    event.stopPropagation();
    if (action === "down") setActive((index) => (index + 1) % rows.length);
    else if (action === "up") setActive((index) => (index - 1 + rows.length) % rows.length);
    else if (action === "pick") pick(rows[Math.min(active, rows.length - 1)]!);
    else { dismissed.current = trigger.start; setTrigger(null); }
    return true;
  };

  const measure = useCallback(() => {
    const element = ref.current;
    if (!element || !trigger) return;
    const caret = caretRect(element, trigger.start);
    setPlace(popoverPlace(caret, { width: window.innerWidth, height: window.innerHeight }, listRef.current?.offsetHeight ?? 200));
  }, [trigger, ref]);
  useLayoutEffect(() => { if (open) measure(); else setPlace(null); }, [open, measure, rows.length]);
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [open, measure]);

  const List = runtime?.EmojiSuggestList;
  const list = open && List && typeof document !== "undefined" ? createPortal(<div ref={listRef} className="emoji-suggest-popover" style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden" }}>
    <List id={listId} rows={rows} active={Math.min(active, rows.length - 1)} onPick={pick} onActive={setActive} />
  </div>, document.body) : null;

  return {
    open,
    trigger,
    listId,
    activeId: open ? emojiOptionId(listId, Math.min(active, rows.length - 1)) : undefined,
    change,
    read,
    keyDown,
    close: () => setTrigger(null),
    list
  };
}
