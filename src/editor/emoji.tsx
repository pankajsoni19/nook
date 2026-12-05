import { Extension, InputRule, type Editor } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionMatch, type SuggestionProps } from "@tiptap/suggestion";
import { ReactRenderer } from "@tiptap/react";
import { useState } from "react";
import { emojiRuntimeIfLoaded, loadEmojiRuntime } from "../ui/emojiData";
import { findCompletedShortcode, findEmojiTrigger } from "../ui/emojiTrigger";
import type { EmojiSuggestRow } from "../ui/EmojiSuggestList";
import { mentionKeyAction } from "../ui/mentions/mentionModel";

/**
 * Emoji in the rich editor (docs/plan/EMOJI.md D1400, D1406, D1407, D1412): the `:shortcode` list, the
 * `:name:` conversion as an input rule (Backspace right after it restores the typed text), and the
 * `openEmojiPicker` command behind the slash item "Emoji" and the note toolbar button.
 *
 * UI only, so it is not part of the note schema (extensions.ts): an emoji is plain text. `NoteEditor`
 * adds it with `onOpen`, which shows the picker for that editor. The trigger rule is the textarea's
 * (src/ui/emojiTrigger.ts), so both composers behave the same.
 */

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    emoji: {
      /** Opens the emoji picker at the caret; a pick is inserted at the selection. */
      openEmojiPicker: () => ReturnType;
    };
  }
}

const isPhone = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 760px)").matches;

/** Whether `$position` is inside a code block or inline code (the list and the conversion stay off there). */
export function inCode($position: ResolvedPos) {
  return Boolean($position.parent.type.spec.code) || $position.marks().some((mark) => mark.type.spec.code);
}

/**
 * The last 40 characters of the textblock before `$position` (a trigger is at most 34 long with the
 * character before it), a hard break as a line break and other inline nodes as one object character;
 * every node counts one position per character, so offsets map straight back to positions.
 */
function textBefore($position: ResolvedPos) {
  return $position.parent.textBetween(Math.max(0, $position.parentOffset - 40), $position.parentOffset, undefined, (node) => node.type.name === "hardBreak" ? "\n" : "￼");
}

/** The suggestion match for the shared rule (D1406), or null. A ":" that could start a shortcode loads the catalog (D1412). */
export function emojiSuggestionMatch($position: ResolvedPos): SuggestionMatch {
  if (inCode($position)) return null;
  const text = textBefore($position);
  if (!findEmojiTrigger(text, text.length, 0)) return null;
  loadEmojiRuntime().catch(() => undefined);
  const trigger = findEmojiTrigger(text, text.length);
  if (!trigger) return null;
  const from = $position.pos - (text.length - trigger.start);
  return { range: { from, to: $position.pos }, query: trigger.query, text: `:${trigger.query}` };
}

const rowsFor = (query: string): EmojiSuggestRow[] => emojiRuntimeIfLoaded()?.suggestRows(query, isPhone()) ?? [];

type ListProps = { rows: EmojiSuggestRow[]; active: number; onPick: (row: EmojiSuggestRow) => void; onActive: (index: number) => void };

/** The list as a component ReactRenderer can update. */
function EmojiPopover(props: ListProps) {
  const [id] = useState(() => `emoji-list-${Math.random().toString(36).slice(2, 9)}`);
  // Shown only once the chunk is here (the plugin opens only while something matches).
  const List = emojiRuntimeIfLoaded()?.EmojiSuggestList;
  return <div className="emoji-suggest-popover-editor">{List && <List id={id} {...props} />}</div>;
}

export const EmojiSuggestion = Extension.create<{ onOpen: ((editor: Editor) => void) | null }>({
  name: "emojiSuggestion",
  addOptions() {
    return { onOpen: null };
  },
  addCommands() {
    // Without a host to show the picker there is no command, so the slash item is not offered (T721).
    if (!this.options.onOpen) return {};
    return {
      openEmojiPicker: () => ({ editor }) => {
        this.options.onOpen?.(editor);
        return true;
      }
    };
  },
  addInputRules() {
    return [new InputRule({
      // D1407: the closing colon of a known `:name:`, typed (input rules never run on paste, in code, or during composition).
      find: (text) => {
        const runtime = emojiRuntimeIfLoaded();
        if (!runtime) return null;
        const done = findCompletedShortcode(text, text.length, runtime.isShortcode);
        const glyph = done && runtime.shortcodeGlyph(done.shortcode);
        if (!done || !glyph) return null;
        return { index: done.start, text: text.slice(done.start), data: { glyph } };
      },
      handler: ({ state, range, match }) => {
        const glyph = (match.data as { glyph?: string } | undefined)?.glyph;
        if (!glyph) return null;
        state.tr.insertText(glyph, range.from, range.to);
        emojiRuntimeIfLoaded()?.rememberEmoji(glyph);
      }
    })];
  },
  addProseMirrorPlugins() {
    const pluginKey = new PluginKey("emojiSuggestion");
    return [
      Suggestion<EmojiSuggestRow>({
        editor: this.editor,
        pluginKey,
        char: ":",
        findSuggestionMatch: ({ $position }) => emojiSuggestionMatch($position),
        // Never in a read-only view or during IME composition; open only while something matches, so
        // Escape and Enter reach the editor whenever no list shows.
        allow: ({ editor }) => editor.isEditable && !editor.view.composing,
        shouldShow: ({ query }) => rowsFor(query).length > 0,
        items: ({ query }) => rowsFor(query),
        command: ({ editor, range, props }) => {
          editor.chain().focus().insertContentAt(range, { type: "text", text: props.glyph }).run();
          emojiRuntimeIfLoaded()?.rememberEmoji(props.glyph);
        },
        render: () => {
          let renderer: ReactRenderer<unknown, ListProps> | null = null;
          let unmount: (() => void) | null = null;
          let current: SuggestionProps<EmojiSuggestRow> | null = null;
          let active = 0;
          const props = (): ListProps => ({
            rows: current?.items ?? [], active,
            onPick: (row) => current?.command(row),
            onActive: (index) => { active = index; renderer?.updateProps(props()); }
          });
          return {
            onStart(next: SuggestionProps<EmojiSuggestRow>) {
              current = next;
              active = 0;
              renderer = new ReactRenderer(EmojiPopover, { props: props(), editor: next.editor });
              const element = renderer.element as HTMLElement;
              // Above the card dialog and the app frame (the plugin positions it, absolutely, in <body>).
              element.classList.add("emoji-suggest-popover-host");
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
              renderer?.updateProps(props());
            },
            onKeyDown({ event }: SuggestionKeyDownProps) {
              const rows = current?.items ?? [];
              // Escape: the plugin closes the list and keeps this ":" closed until a new one is typed.
              if (event.key === "Escape" || !rows.length) return false;
              const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
              if (action === "down" || action === "up") {
                active = (active + (action === "down" ? 1 : -1) + rows.length) % rows.length;
                renderer?.updateProps(props());
                return true;
              }
              if (action === "pick") {
                current?.command(rows[active] ?? rows[0]!);
                return true;
              }
              return false;
            },
            onExit() {
              unmount?.();
              renderer?.destroy();
              renderer = null;
              unmount = null;
              current = null;
              active = 0;
            }
          };
        }
      })
    ];
  }
});
