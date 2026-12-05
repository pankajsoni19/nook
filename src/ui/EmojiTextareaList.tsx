import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CARET_POPOVER_GAP, caretRect, popoverPlace, type CaretBox } from "./caretPopover";
import { EmojiSuggestList, type EmojiSuggestRow } from "./EmojiSuggestList";

/**
 * The textarea's `:shortcode` list (useEmojiTextarea), placed by the caret of its ":" and drawn on the
 * body; it follows scrolling and resizing. In the emoji chunk (emojiRuntime.ts), since it shows only
 * once that chunk is loaded (D1412). Above the caret it is held by its bottom edge (QA Q7).
 */
export function EmojiTextareaList({ textarea, start, id, rows, active, onPick, onActive }: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  /** Where the ":" is in the text. */
  start: number;
  id: string;
  rows: readonly EmojiSuggestRow[];
  active: number;
  onPick: (row: EmojiSuggestRow) => void;
  onActive: (index: number) => void;
}) {
  const [place, setPlace] = useState<CaretPopoverPlace | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const measure = useCallback(() => {
    const element = textarea.current;
    if (!element) return;
    const caret = caretRect(element, start);
    const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
    setPlace(caretPopoverPlace(caret, { width: window.innerWidth, height: window.innerHeight }, listRef.current?.offsetHeight ?? 200, layoutHeight));
  }, [textarea, start]);
  useLayoutEffect(() => { measure(); }, [measure, rows.length]);
  useEffect(() => {
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [measure]);
  return createPortal(<div ref={listRef} className="emoji-suggest-popover" style={caretPopoverStyle(place)}>
    <EmojiSuggestList id={id} rows={rows} active={active} onPick={onPick} onActive={onActive} />
  </div>, document.body);
}

/**
 * As `popoverPlace`, but above the caret the list is held by its bottom edge (`bottom`, from the
 * viewport's bottom), so a list whose height changes after it was measured never covers the line being
 * typed (the emoji list, EMOJI QA Q7). `layoutHeight` is the height `bottom` is measured from (the
 * layout viewport, `document.documentElement.clientHeight`; on a phone with the keyboard up it can be
 * taller than the visible `viewport`).
 */
export type CaretPopoverPlace = { left: number; width: number; top: number; above: false } | { left: number; width: number; bottom: number; above: true };

export function caretPopoverPlace(caret: CaretBox, viewport: { width: number; height: number }, listHeight: number, layoutHeight = viewport.height): CaretPopoverPlace {
  const { left, top, width } = popoverPlace(caret, viewport, listHeight);
  if (top >= caret.top) return { left, width, top, above: false };
  return { left, width, bottom: layoutHeight - caret.top + CARET_POPOVER_GAP, above: true };
}

/** The inline style for a placed list (hidden until placed). */
export function caretPopoverStyle(place: CaretPopoverPlace | null) {
  if (!place) return { visibility: "hidden" as const };
  return place.above ? { left: place.left, bottom: place.bottom, width: place.width } : { left: place.left, top: place.top, width: place.width };
}
