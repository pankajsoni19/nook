import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import { EmojiSuggestion } from "./emoji";
import { LazyEmojiPickerPanel, preloadEmojiPicker } from "../ui/emojiPickerLazy";
import { useSheet, type PopupAnchor } from "../ui/Listbox";

/**
 * The emoji picker for a Tiptap editor (docs/plan/EMOJI.md D1409, D1411, "Reusing emoji in a new
 * composer"): the `EmojiSuggestion` extension wired to a picker that opens at the caret (`/emoji`) or
 * at a toolbar button, inserts a pick at the editor's last selection, and gives the editor its focus
 * back at once (EMOJI QA Q5, Q6). A host adds `extension` to its editor, renders `element`, and calls
 * `toggle(editor, button)` from a button of its own:
 *
 *   const emoji = useEditorEmojiPicker();
 *   const editor = useEditor({ extensions: [...mine, emoji.extension] });
 *   <button aria-expanded={emoji.open} onMouseDown={(e) => e.preventDefault()} onClick={(e) => emoji.toggle(editor, e.currentTarget)}>…</button>
 *   {emoji.element}
 */
export type EditorEmojiPicker = {
  /** `EmojiSuggestion` configured to open this picker (`/emoji`); made once, for `useEditor`. */
  extension: ReturnType<typeof EmojiSuggestion.configure>;
  open: boolean;
  /** Opens the picker against `anchor` (a toolbar button), or at the caret without one. */
  openPicker: (editor: Editor, anchor?: HTMLElement | null) => void;
  /** A button's press: opens, or (when open) closes with focus back in the editor. */
  toggle: (editor: Editor, anchor: HTMLElement | null) => void;
  /** The picker, while open: render it inside the editor's surface. */
  element: ReactNode;
};

/**
 * The caret's box, read when the popover is placed (and again on scroll), not when it is asked for:
 * `/emoji` asks before its slash text is deleted (EMOJI review R8). The last good box is kept for a
 * destroyed editor.
 */
export function caretAnchor(editor: Editor): PopupAnchor {
  let last = new DOMRect(0, 0, 1, 1);
  return {
    getBoundingClientRect: () => {
      try {
        if (!editor.isDestroyed) {
          const coords = editor.view.coordsAtPos(editor.state.selection.from);
          last = new DOMRect(coords.left, coords.top, Math.max(1, coords.right - coords.left), coords.bottom - coords.top);
        }
      } catch { /* a position the view cannot draw: keep the last box */ }
      return last;
    }
  };
}

/** Focus back in the editor now (Tiptap's own `focus` command waits a frame, so a key typed at once was lost). */
function focusEditor(editor: Editor) {
  if (editor.isDestroyed) return;
  editor.view.focus();
}

export function useEditorEmojiPicker({ onOpenChange }: { onOpenChange?: (open: boolean) => void } = {}): EditorEmojiPicker {
  const [picker, setPicker] = useState<{ editor: Editor } | null>(null);
  const anchorRef = useRef<PopupAnchor | null>(null);
  const layerRef = useRef<HTMLSpanElement | null>(null);
  const sheet = useSheet("auto");
  const pickerRef = useRef(picker);
  pickerRef.current = picker;

  const openPicker = (editor: Editor, anchor: HTMLElement | null = null) => {
    if (editor.isDestroyed || !editor.isEditable) return;
    anchorRef.current = anchor ?? caretAnchor(editor);
    preloadEmojiPicker();
    setPicker({ editor });
  };
  const toggle = (editor: Editor, anchor: HTMLElement | null) => {
    const current = pickerRef.current;
    if (!current) { openPicker(editor, anchor); return; }
    setPicker(null);
    focusEditor(current.editor);
  };
  const latest = useRef(openPicker);
  latest.current = openPicker;
  const [extension] = useState(() => EmojiSuggestion.configure({ onOpen: (editor: Editor) => latest.current(editor, null) }));

  const open = picker !== null;
  const changed = useRef(onOpenChange);
  changed.current = onOpenChange;
  // Told on each change, and closed with the editor (another note opened while it was up).
  useEffect(() => {
    changed.current?.(open);
    return open ? () => changed.current?.(false) : undefined;
  }, [open]);

  const element = picker && <span ref={layerRef} className="emoji-insert-layer">
    <LazyEmojiPickerPanel insert sheet={sheet} anchorRef={anchorRef} containerRef={layerRef} title="Insert emoji"
      onClose={() => setPicker(null)}
      returnFocus={() => focusEditor(picker.editor)}
      onPick={(glyph) => {
        const target = picker.editor;
        if (target.isDestroyed || !target.isEditable) return;
        focusEditor(target);
        target.chain().focus().insertContent({ type: "text", text: glyph }).run();
      }} />
  </span>;

  return { extension, open, openPicker, toggle, element };
}
