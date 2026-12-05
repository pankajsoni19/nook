import type { ResolvedPos } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import type { SuggestionMatch } from "@tiptap/suggestion";
import { findCompletedShortcode } from "../ui/emojiConvert";
import { findEmojiTrigger, oddBackticks } from "../ui/emojiTrigger";
import { emojiSuggestionMatch, rowsFor } from "./emoji";

/**
 * The rich editor's emoji rules that need the catalog (src/editor/emoji.tsx keeps only the shell): the
 * `:query` match and the `:name:` input rule. In the emoji chunk (emojiRuntime.ts, D1412): without the
 * catalog neither can show or convert anything.
 */

/**
 * Whether an inline code span typed with a backtick is still open before `$position` (`` x `a :ta ``):
 * an odd number of literal backticks in the textblock's plain text before it, as in a textarea (review R6).
 * Text already marked as code is skipped (its backticks are content, not delimiters).
 */
export function openBacktickBefore($position: ResolvedPos) {
  let text = "";
  $position.parent.forEach((node, offset) => {
    if (offset >= $position.parentOffset || !node.isText || node.marks.some((mark) => mark.type.spec.code)) return;
    text += node.text!.slice(0, $position.parentOffset - offset);
  });
  return oddBackticks(text);
}

/** The `:query` ending at `$position` (whose textblock text before it is `text`), as a suggestion match, or null. */
export function editorSuggestionMatch($position: ResolvedPos, text: string): SuggestionMatch {
  if (openBacktickBefore($position)) return null;
  const trigger = findEmojiTrigger(text, text.length);
  if (!trigger) return null;
  const from = $position.pos - (text.length - trigger.start);
  return { range: { from, to: $position.pos }, query: trigger.query, text: `:${trigger.query}` };
}

/** The input rule's match: a typed closing colon of a known `:name:` at the end of `text` (D1407). */
export function shortcodeRuleMatch(text: string, isShortcode: (name: string) => boolean, glyphFor: (name: string) => string | null) {
  const done = findCompletedShortcode(text, text.length, isShortcode);
  const glyph = done && glyphFor(done.shortcode);
  return done && glyph ? { index: done.start, text: text.slice(done.start), data: { glyph } } : null;
}

/**
 * Writes the conversion (not inside an inline code span still being typed, review R6); false when it
 * does not apply. `typed` is the matched `:name:`: it converts only when the document already holds it
 * up to the closing colon, the one character typed (D1407). Text inserted several characters at once
 * (dictation, a text expander, a burst the browser reports as one input) gives Tiptap's rule a range
 * that does not hold the name (with text before it, one that ends before it starts): no conversion
 * then, as with a paste and in a textarea, rather than a write at the wrong place (EMOJI QA2).
 */
export function applyShortcodeRule(state: EditorState, range: { from: number; to: number }, glyph: string | undefined, typed: string) {
  if (!glyph || range.from > range.to) return false;
  const held = typed.slice(0, -1);
  if (state.doc.textBetween(range.from, Math.min(range.to, range.from + held.length)) !== held) return false;
  if (openBacktickBefore(state.doc.resolve(range.from))) return false;
  state.tr.insertText(glyph, range.from, range.to);
  return true;
}

/** A pictograph (an emoji) in an "@" query. */
const EMOJI_IN_QUERY = /\p{Extended_Pictographic}/u;

/**
 * Whether the @mention picker must stay closed (EMOJI review R4, R5): the emoji list shows at the caret
 * (`@ana :ta`: the nearer trigger wins), or an emoji is already in the "@" query (`@ana 🎉` is no name
 * to search for). Without this chunk neither can happen through Nook, so mention.tsx asks only when it
 * is loaded.
 */
export function blocksMention(state: EditorState, range: { from: number; to: number }) {
  const match = emojiSuggestionMatch(state.selection.$from);
  return Boolean(match && rowsFor(match.query).length > 0) || EMOJI_IN_QUERY.test(state.doc.textBetween(range.from, range.to, " ", " "));
}
