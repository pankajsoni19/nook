import { ReactRenderer } from "@tiptap/react";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { EmojiSuggestList, type EmojiSuggestRow } from "../ui/EmojiSuggestList";
import { mentionKeyAction } from "../ui/mentions/mentionModel";
import { emojiOptionId } from "../ui/emojiTrigger";
import { hideListAria, showListAria, suggestionListId } from "./suggestionAria";

/**
 * The rich editor's `:shortcode` list (src/editor/emoji.tsx): the suggestion plugin's renderer. It
 * lives in the emoji chunk (emojiRuntime.ts), since the list only opens once that chunk is loaded
 * (D1412), so the main chunk carries only the plugin's shell.
 */

type ListProps = { id: string; rows: EmojiSuggestRow[]; active: number; onPick: (row: EmojiSuggestRow) => void; onActive: (index: number) => void };

/** The list as a component ReactRenderer can update. */
function EmojiPopover(props: ListProps) {
  return <div className="emoji-suggest-popover-editor"><EmojiSuggestList {...props} /></div>;
}

export function emojiSuggestRenderer() {
  let renderer: ReactRenderer<unknown, ListProps> | null = null;
  let unmount: (() => void) | null = null;
  let current: SuggestionProps<EmojiSuggestRow> | null = null;
  let active = 0;
  // The editable element and the list's id, for the editor's aria-controls and aria-activedescendant.
  let dom: HTMLElement | null = null;
  const id = suggestionListId("emoji");
  const props = (): ListProps => ({
    id, rows: current?.items ?? [], active,
    onPick: (row) => current?.command(row),
    onActive: (index) => { active = index; refresh(); }
  });
  const refresh = () => {
    renderer?.updateProps(props());
    if (dom) showListAria(dom, id, current?.items.length ? emojiOptionId(id, active) : null);
  };
  return {
    onStart(next: SuggestionProps<EmojiSuggestRow>) {
      current = next;
      active = 0;
      dom = next.editor.view.dom;
      renderer = new ReactRenderer(EmojiPopover, { props: props(), editor: next.editor });
      showListAria(dom, id, next.items.length ? emojiOptionId(id, 0) : null);
      const element = renderer.element as HTMLElement;
      // Above the card dialog and the app frame (the plugin positions it, absolutely, in <body>).
      element.classList.add("emoji-suggest-popover-host");
      // Out of the flow before the first measure: as a block in <body> it is the page's width, so the
      // first placement put the list at the viewport's left edge until a resize observer re-placed it
      // (EMOJI QA2, desktop; a frame or longer where frames are not painted).
      Object.assign(element.style, { position: "absolute", left: "0px", top: "0px" });
      unmount = next.mount(element, {
        // Kept 12 px inside the viewport's sides (a phone's caret near the left edge).
        onPosition: ({ x, y, strategy }) => {
          const scrollX = strategy === "absolute" ? window.scrollX : 0;
          const max = scrollX + window.innerWidth - element.offsetWidth - 12;
          Object.assign(element.style, { position: strategy, left: `${Math.max(scrollX + 12, Math.min(x, max))}px`, top: `${y}px` });
        }
      });
    },
    onUpdate(next: SuggestionProps<EmojiSuggestRow>) {
      if (next.query !== current?.query) active = 0;
      current = next;
      active = Math.min(active, Math.max(0, next.items.length - 1));
      refresh();
    },
    onKeyDown({ event }: SuggestionKeyDownProps) {
      const rows = current?.items ?? [];
      // Escape: the plugin closes the list and keeps this ":" closed until a new one is typed.
      if (event.key === "Escape" || !rows.length) return false;
      const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
      if (action === "down" || action === "up") {
        active = (active + (action === "down" ? 1 : -1) + rows.length) % rows.length;
        refresh();
        return true;
      }
      if (action === "pick") {
        current?.command(rows[active] ?? rows[0]!);
        return true;
      }
      return false;
    },
    onExit() {
      hideListAria(dom, id);
      dom = null;
      unmount?.();
      renderer?.destroy();
      renderer = null;
      unmount = null;
      current = null;
      active = 0;
    }
  };
}
