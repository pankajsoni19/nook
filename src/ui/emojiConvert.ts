import { findEmojiTrigger, insertAtCaret } from "./emojiTrigger";
import { notify } from "./notify";

/**
 * Writing an emoji into text (docs/plan/EMOJI.md D1407, review R7): a completed `:name:`, and an insert
 * that respects the field's length limit. Pure apart from the notice. In the emoji chunk
 * (emojiRuntime.ts): both need the catalog or a pick from it.
 */

/**
 * A `:name:` whose closing colon is the character before `caret`, when `name` is a known shortcode
 * (D1407): the range to replace. The opening colon follows the same position rule as the list. A
 * one-character name counts here (`:x:`), since only an exact shortcode converts.
 */
export function findCompletedShortcode(text: string, caret: number, isShortcode: (name: string) => boolean): { start: number; end: number; shortcode: string } | null {
  if (caret < 3 || text[caret - 1] !== ":") return null;
  const trigger = findEmojiTrigger(text, caret - 1, 1);
  if (!trigger || !isShortcode(trigger.query.toLowerCase())) return null;
  return { start: trigger.start, end: caret, shortcode: trigger.query.toLowerCase() };
}

/** The notice when an emoji would take a field past its length limit. */
export const EMOJI_NO_ROOM = "No room for the emoji: the text is at its length limit.";

/**
 * Whether `next` may replace `current` in a field with `maxLength` (the textarea's property: -1 or
 * undefined when there is none). An insert that would go past the limit is refused whole, never cut.
 */
export function fitsMaxLength(next: string, current: string, maxLength: number | undefined) {
  if (maxLength === undefined || maxLength < 0) return true;
  return next.length <= maxLength || next.length <= current.length;
}

/** `glyph` in place of `start`–`end`, or null (with a notice) when that would pass `maxLength`. */
export function insertWithin(text: string, start: number, end: number, glyph: string, maxLength: number | undefined) {
  const next = insertAtCaret(text, start, end, glyph);
  if (fitsMaxLength(next.text, text, maxLength)) return next;
  notify.warning(EMOJI_NO_ROOM, { id: "emoji-no-room" });
  return null;
}
