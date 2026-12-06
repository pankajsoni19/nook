import { useMemo, useRef, useState, type ChangeEvent, type RefObject } from "react";
import { emojiRuntimeIfLoaded } from "../ui/emojiData";
import { useEmojiTextarea } from "../ui/emojiTextarea";
import { preloadEmojiPicker } from "../ui/emojiPickerLazy";
import type { PopupAnchor } from "../ui/Listbox";
import { pickerAnchorBox } from "./composerModel";
import { writeUndoable } from "./textEdit";

/**
 * Emoji in the Messages composer and the inline edit, on lane EMOJI's shared pieces
 * (docs/plan/EMOJI.md "Reusing emoji in a new composer", D1408, D1423): the `:shortcode` list and the
 * typed `:name:` conversion come from `useEmojiTextarea`, the picker is `LazyEmojiPickerPanel` in
 * insert mode, and an insert goes through the emoji chunk's `insertWithin`.
 *
 * The one adaptation: Messages' textareas are UNCONTROLLED (a controlled textarea's child text changes
 * on every key, and under the shell's `:has()` rules that restyled the whole page per keystroke; see
 * Composer.tsx). So the hook's `bind()` (which sets `value`) is not used; its lower-level `change`,
 * `read`, `keyDown` and `close` are, and every text the hook writes (a pick, a conversion) is written
 * into the textarea directly before the host's mirror state is told. React never owns the value.
 */
export function useUncontrolledEmoji({ ref, value, onText, competingStart = null, onDone }: {
  ref: RefObject<HTMLTextAreaElement | null>; value: string; onText: (text: string) => void;
  /** Where the @mention list's query starts (MSG-B): the trigger nearer the caret wins, as in MentionTextarea. */
  competingStart?: number | null;
  /** After an emoji went in, or Escape closed the list: an open @mention query closes too. */
  onDone?: () => void;
}) {
  /** True while `write` puts text in: the input event that edit fires is ours, not typing (no list opens from it). */
  const writing = useRef(false);
  const write = (next: string) => {
    const element = ref.current;
    if (element && element.value !== next) {
      // One undoable edit (review C): Ctrl/⌘+Z takes back a format, an emoji or a mention pick.
      writing.current = true;
      try { writeUndoable(element, next); } finally { writing.current = false; }
    }
    onText(next);
  };
  const emoji = useEmojiTextarea({ ref, value, onValueChange: write, competingStart, onDone });
  return {
    open: emoji.open,
    list: emoji.list,
    /** First in the host's onKeyDown: true when the list took the key (Enter, Tab, Escape, arrows); the host must then do nothing. */
    keyDown: emoji.keyDown,
    write,
    writing,
    props: {
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        if (writing.current) return;
        const text = emoji.change(event);
        // A typed `:name:` became its emoji: the hook puts the caret back once the mirror re-renders.
        if (text !== event.target.value) event.target.value = text;
        onText(text);
      },
      onSelect: (event: { currentTarget: HTMLTextAreaElement }) => emoji.read(event.currentTarget.value),
      onBlur: () => emoji.close(),
      "aria-autocomplete": "list" as const,
      "aria-controls": emoji.open ? emoji.listId : undefined,
      "aria-activedescendant": emoji.activeId,
      "aria-expanded": emoji.open ? true : undefined
    }
  };
}

/**
 * The composer's emoji button: the shared picker in insert mode, the pick at the caret (or over the
 * selection) the textarea had when the picker opened, focus and caret back after. On a computer the
 * popover opens ABOVE the whole composer box, right-aligned with it, so it never covers the text being
 * typed or Send (QA 1585: anchored on the button it covered both); at phone width it is the shared
 * bottom sheet, which browser Back closes.
 */
export function useComposerPicker({ textRef, boxRef, buttonRef, rootRef, value, write }: {
  textRef: RefObject<HTMLTextAreaElement | null>;
  boxRef: RefObject<HTMLElement | null>;
  buttonRef: RefObject<HTMLElement | null>;
  rootRef: RefObject<HTMLElement | null>;
  value: string;
  write: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const selection = useRef({ start: 0, end: 0 });
  const valueRef = useRef(value);
  valueRef.current = value;
  const anchorRef = useMemo<RefObject<PopupAnchor | null>>(() => ({
    current: {
      getBoundingClientRect: () => {
        const box = boxRef.current?.getBoundingClientRect();
        const button = buttonRef.current?.getBoundingClientRect();
        const popup = rootRef.current?.querySelector<HTMLElement>(".ui-popup");
        const rect = pickerAnchorBox(box ?? null, button ?? null, popup?.offsetWidth ?? 0);
        return { ...rect, x: rect.left, y: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, toJSON: () => rect } as DOMRect;
      }
    }
  }), [boxRef, buttonRef, rootRef]);

  const restore = (caret?: number) => {
    const element = textRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    if (caret === undefined) element.setSelectionRange(selection.current.start, selection.current.end);
    else element.setSelectionRange(caret, caret);
  };
  const toggle = () => {
    if (open) { setOpen(false); restore(); return; }
    const element = textRef.current;
    const end = element?.value.length ?? valueRef.current.length;
    selection.current = element ? { start: Math.min(element.selectionStart, end), end: Math.min(element.selectionEnd, end) } : { start: end, end };
    preloadEmojiPicker();
    setOpen(true);
  };
  const insert = (glyph: string) => {
    const element = textRef.current;
    const current = element?.value ?? valueRef.current;
    // A pick comes from the loaded catalog, so the emoji chunk is here (refused whole past a maxLength).
    const next = emojiRuntimeIfLoaded()?.insertWithin(current, selection.current.start, selection.current.end, glyph, element?.maxLength);
    if (!next) { restore(); return; }
    write(next.text);
    restore(next.caret);
  };
  return { open, toggle, close: () => setOpen(false), insert, restore: () => restore(), anchorRef };
}
