/**
 * Writing into Messages' UNCONTROLLED textareas so the browser's own undo keeps working (review C):
 * a format, an emoji or a mention pick replaces only the part that changed, through
 * `document.execCommand("insertText")` (the one way an edit joins the native undo stack), with
 * `setRangeText` and then a plain assignment as fallbacks where it is missing or refused.
 */

/** The one span that differs between two texts: replace `[start, end)` of `before` with `insert` to get `after`. */
export function textDiff(before: string, after: string): { start: number; end: number; insert: string } {
  let start = 0;
  const shortest = Math.min(before.length, after.length);
  while (start < shortest && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let tail = 0;
  while (tail < shortest - start && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail += 1;
  return { start, end: before.length - tail, insert: after.slice(start, after.length - tail) };
}

type Doc = Pick<Document, "activeElement"> & { execCommand?: (command: string, ui?: boolean, value?: string) => boolean };

/**
 * Sets the textarea's text to `next` as one undoable edit (Ctrl/⌘+Z brings the text before it back).
 * Returns how it was written (tests). The caller sets the selection afterwards, as before.
 */
export function writeUndoable(element: HTMLTextAreaElement, next: string, doc: Doc | null = typeof document === "undefined" ? null : document): "same" | "insertText" | "setRangeText" | "value" {
  const before = element.value;
  if (before === next) return "same";
  const { start, end, insert } = textDiff(before, next);
  if (doc && typeof doc.execCommand === "function") {
    if (doc.activeElement !== element) element.focus({ preventScroll: true });
    try {
      element.setSelectionRange(start, end);
      // An empty insert is a deletion of the selection.
      const done = insert ? doc.execCommand("insertText", false, insert) : doc.execCommand("delete", false);
      if (done && element.value === next) return "insertText";
    } catch { /* not supported here: the fallbacks below */ }
  }
  if (element.value !== before) element.value = before;
  if (typeof element.setRangeText === "function") {
    try {
      element.setRangeText(insert, start, end, "end");
      if (element.value === next) return "setRangeText";
    } catch { /* below */ }
  }
  element.value = next;
  return "value";
}
