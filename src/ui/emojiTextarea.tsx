import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from "react";
import { loadEmojiRuntime, useEmojiRuntime } from "./emojiData";
import { emojiOptionId, findEmojiTrigger, insideTextareaCode, type EmojiTrigger } from "./emojiTrigger";
import type { EmojiSuggestRow } from "./EmojiSuggestList";
import { useIsPhone } from "./Listbox";
import { mentionKeyAction } from "./mentions/mentionModel";

/**
 * `:shortcode` autocomplete and `:name:` conversion for a `<textarea>` (docs/plan/EMOJI.md D1406–D1408,
 * D1413). MentionTextarea uses it, so every comment box and note field built on it has both; any other
 * textarea can adopt it with `bind` (docs/plan/EMOJI.md, "Reusing emoji in a new composer"):
 *
 *   const emoji = useEmojiTextarea({ ref, value, onValueChange: setValue });
 *   <textarea {...emoji.bind({ onKeyDown: send })} />{emoji.list}
 *
 * The list never takes focus: the textarea keeps it and points at the active row. ↑/↓ move, Enter or
 * Tab pick, Escape closes only the list (that ":" stays closed until a new one is typed), and the
 * mouse works. Nothing happens inside Markdown code, during IME composition, or in a read-only or
 * disabled field. A pick or a conversion that would pass the field's `maxLength` is refused whole.
 */

type Options = {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  /** The new text; from the textarea's own change, with its event (its native inputType and isComposing). */
  onValueChange: (value: string, event?: ChangeEvent<HTMLTextAreaElement>) => void;
  /** Where another picker's trigger starts (the @mention one): the nearer trigger to the caret wins. */
  competingStart?: number | null;
  /**
   * After the list is done: a pick or a conversion wrote an emoji, or Escape closed it (MentionTextarea
   * then closes an open @mention query too, review R5).
   */
  onDone?: () => void;
};

/** The host's own handlers, run after the hook's (`onKeyDown` only when the list did not use the key). */
export type EmojiTextareaHandlers = {
  onChange?: (text: string, event: ChangeEvent<HTMLTextAreaElement>) => void;
  onSelect?: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void;
};

export type EmojiTextareaProps = {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  onSelect: (event: SyntheticEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur: (event: FocusEvent<HTMLTextAreaElement>) => void;
  "aria-autocomplete": "list";
  "aria-controls": string | undefined;
  "aria-activedescendant": string | undefined;
  "aria-expanded": true | undefined;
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
  /** Every prop a plain `<textarea>` needs, wrapping the host's own handlers. */
  bind: (handlers?: EmojiTextareaHandlers) => EmojiTextareaProps;
  list: ReactNode;
};

const usable = (element: HTMLTextAreaElement | null): element is HTMLTextAreaElement =>
  element !== null && !element.readOnly && !element.disabled && element.selectionStart === element.selectionEnd;

export function useEmojiTextarea({ ref, value, onValueChange, competingStart = null, onDone }: Options): EmojiTextarea {
  const listId = useId();
  const phone = useIsPhone();
  const runtime = useEmojiRuntime(false);
  const [trigger, setTrigger] = useState<EmojiTrigger | null>(null);
  const [active, setActive] = useState(0);
  // A ":" the person closed with Escape stays closed until they type a new one.
  const dismissed = useRef<number | null>(null);
  const caretAfter = useRef<number | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const read = useCallback((text: string) => {
    const element = ref.current;
    if (!usable(element)) { setTrigger(null); return; }
    const caret = element.selectionStart;
    // D1412: a ":" that could start a shortcode starts loading the catalog.
    if (findEmojiTrigger(text, caret, 0) && !insideTextareaCode(text, caret)) loadEmojiRuntime({ passive: true }).catch(() => undefined);
    const found = findEmojiTrigger(text, caret);
    const next = found && !insideTextareaCode(text, found.start) && found.start !== dismissed.current ? found : null;
    if (!found) dismissed.current = null;
    setTrigger((current) => current && next && current.start === next.start && current.query === next.query ? current : next);
  }, [ref]);

  // The host changed the text (sent and cleared the box) or disabled the field while the list was
  // open: read the field again, which closes the list when its ":query" is gone (review R2).
  useLayoutEffect(() => {
    const element = ref.current;
    // read() closes it for a field that is no longer usable.
    if (trigger && element && (!usable(element) || element.value.slice(trigger.start, element.selectionStart) !== `:${trigger.query}`)) read(element.value);
  });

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

  const pick = (row: EmojiSuggestRow) => {
    const element = ref.current;
    if (!element || !trigger) return;
    setTrigger(null);
    element.focus();
    // Refused whole, with a notice, past the field's maxLength (review R7).
    const next = runtime?.insertWithin(value, trigger.start, element.selectionStart, row.glyph, element.maxLength);
    if (!next) return;
    runtime!.rememberEmoji(row.glyph);
    caretAfter.current = next.caret;
    onValueChange(next.text);
    doneRef.current?.();
  };

  const change = (event: ChangeEvent<HTMLTextAreaElement>) => {
    const text = event.target.value;
    const native = event.nativeEvent as InputEvent;
    const element = event.target;
    // D1407: only a typed closing colon converts; never a paste, a drop, an undo, or IME composition.
    const typed = !native.isComposing && !/^(insertFrom|history|delete)/.test(native.inputType ?? "") && text.length === value.length + 1;
    const next = typed && runtime && usable(element) ? runtime.convertTyped(text, element.selectionStart, element.maxLength) : null;
    if (next) {
      setTrigger(null);
      caretAfter.current = next.caret;
      doneRef.current?.();
      return next.text;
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
    else { dismissed.current = trigger.start; setTrigger(null); doneRef.current?.(); }
    return true;
  };

  const close = () => setTrigger(null);
  const activeId = open ? emojiOptionId(listId, Math.min(active, rows.length - 1)) : undefined;
  const bind = (handlers: EmojiTextareaHandlers = {}): EmojiTextareaProps => ({
    ref,
    value,
    onChange: (event) => { const text = change(event); onValueChange(text, event); handlers.onChange?.(text, event); },
    onSelect: (event) => { read(event.currentTarget.value); handlers.onSelect?.(event); },
    onKeyDown: (event) => { if (!keyDown(event)) handlers.onKeyDown?.(event); },
    onBlur: (event) => { close(); handlers.onBlur?.(event); },
    "aria-autocomplete": "list",
    "aria-controls": open ? listId : undefined,
    "aria-activedescendant": activeId,
    "aria-expanded": open ? true : undefined
  });

  // The list (placement, portal) is in the emoji chunk, which is loaded whenever rows exist.
  const List = runtime?.EmojiTextareaList;
  const list = open && List && typeof document !== "undefined"
    ? <List textarea={ref} start={trigger.start} id={listId} rows={rows} active={Math.min(active, rows.length - 1)} onPick={pick} onActive={setActive} />
    : null;

  return { open, trigger, listId, activeId, change, read, keyDown, close, bind, list };
}
