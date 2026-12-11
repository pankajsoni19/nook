import { Extension, InputRule, type Editor } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { type SuggestionKeyDownProps, type SuggestionMatch, type SuggestionProps } from "@tiptap/suggestion";
import { emojiRuntimeIfLoaded, loadEmojiRuntime, type EmojiRuntime } from "../ui/emojiData";
import { findEmojiTrigger } from "../ui/emojiTrigger";
import type { EmojiSuggestRow } from "../ui/EmojiSuggestList";
import { autocompleteAttribute, closeWhenLeft, listHistoryLayer } from "./suggestionAria";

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

/**
 * The suggestion match for the shared rule (D1406), or null. A ":" that could start a shortcode loads
 * the catalog (D1412); the rest of the rule (an inline code span still open, the query) is in the emoji
 * chunk (emojiEditorRules.ts), since nothing can show before it is here.
 */
export function emojiSuggestionMatch($position: ResolvedPos): SuggestionMatch {
  if (inCode($position)) return null;
  const text = textBefore($position);
  if (!findEmojiTrigger(text, text.length, 0)) return null;
  const runtime = emojiRuntimeIfLoaded();
  if (!runtime) loadEmojiRuntime({ passive: true }).catch(() => undefined);
  return runtime ? runtime.editorSuggestionMatch($position, text) : null;
}

/** The list's rows for `query` (none before the emoji chunk is here). */
export const rowsFor = (query: string): EmojiSuggestRow[] => emojiRuntimeIfLoaded()?.suggestRows(query, isPhone()) ?? [];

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
      // Not inside an inline code span still being typed (review R6). Both halves are in the emoji chunk.
      find: (text) => {
        const runtime = emojiRuntimeIfLoaded();
        return runtime ? runtime.shortcodeRuleMatch(text, runtime.isShortcode, runtime.shortcodeGlyph) : null;
      },
      handler: ({ state, range, match }) => {
        const glyph = (match.data as { glyph?: string } | undefined)?.glyph;
        const runtime = emojiRuntimeIfLoaded();
        if (!runtime?.applyShortcodeRule(state, range, glyph, match[0])) return null;
        runtime.rememberEmoji(glyph!);
      }
    })];
  },
  addProseMirrorPlugins() {
    const pluginKey = new PluginKey("emojiSuggestion");
    return [
      autocompleteAttribute(this.editor),
      closeWhenLeft(pluginKey),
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
        // The list itself is in the emoji chunk (emojiSuggestRender.tsx): it starts only while rows
        // match, which needs that chunk, so the main chunk keeps just this hand-off.
        render: () => {
          let inner: ReturnType<EmojiRuntime["emojiSuggestRenderer"]> | null = null;
          // D1766: while the list shows, browser Back closes it and stays on the note.
          let releaseLayer: (() => void) | null = null;
          return {
            onStart(next: SuggestionProps<EmojiSuggestRow>) {
              inner = emojiRuntimeIfLoaded()?.emojiSuggestRenderer() ?? null;
              inner?.onStart(next);
              if (inner) releaseLayer = listHistoryLayer(next.editor, pluginKey);
            },
            onUpdate: (next: SuggestionProps<EmojiSuggestRow>) => inner?.onUpdate(next),
            onKeyDown: (props: SuggestionKeyDownProps) => inner?.onKeyDown(props) ?? false,
            onExit() {
              releaseLayer?.();
              releaseLayer = null;
              inner?.onExit();
              inner = null;
            }
          };
        }
      })
    ];
  }
});
