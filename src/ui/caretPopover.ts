/**
 * Where a small list goes next to a `<textarea>`'s caret (the @mention picker and the emoji
 * `:shortcode` list, docs/plan/EMOJI.md "Reusing emoji in a new composer"). No library: the caret's box
 * is measured with a hidden copy of the textarea.
 */

export const CARET_POPOVER_WIDTH = 280;
/** The gap between the caret line and the list. */
export const CARET_POPOVER_GAP = 6;

export type CaretBox = { left: number; top: number; height: number };

/** The caret's box in viewport coordinates. */
export function caretRect(textarea: HTMLTextAreaElement, position: number): CaretBox {
  const style = window.getComputedStyle(textarea);
  const mirror = document.createElement("div");
  for (const name of ["boxSizing", "width", "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "textTransform", "textIndent", "tabSize"] as const) {
    mirror.style[name] = style[name];
  }
  Object.assign(mirror.style, { position: "fixed", visibility: "hidden", top: "0", left: "-9999px", whiteSpace: "pre-wrap", overflowWrap: "break-word", overflow: "hidden" });
  mirror.textContent = textarea.value.slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = "​";
  mirror.append(marker);
  document.body.append(mirror);
  const box = textarea.getBoundingClientRect();
  const lineHeight = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.4 || 18;
  const left = box.left + marker.offsetLeft - textarea.scrollLeft;
  const top = box.top + marker.offsetTop - textarea.scrollTop;
  mirror.remove();
  return { left: Math.min(Math.max(left, box.left), box.right), top: Math.min(Math.max(top, box.top), box.bottom - lineHeight), height: lineHeight };
}

/** Where the list goes: under the caret line, or above it when there is no room below; inside the viewport (the @mention list). */
export function popoverPlace(caret: CaretBox, viewport: { width: number; height: number }, listHeight: number) {
  const width = Math.min(CARET_POPOVER_WIDTH, viewport.width - 24);
  const left = Math.max(12, Math.min(caret.left - 12, viewport.width - width - 12));
  const below = caret.top + caret.height + CARET_POPOVER_GAP;
  const top = below + listHeight > viewport.height - 12 && caret.top - listHeight - CARET_POPOVER_GAP >= 12 ? caret.top - listHeight - CARET_POPOVER_GAP : below;
  return { left, top, width };
}
