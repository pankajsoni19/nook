/**
 * Where a `:shortcode` starts (docs/plan/EMOJI.md D1406, D1407), shared by the rich editor
 * (src/editor/emoji.tsx) and every textarea (emojiTextarea.tsx), so both behave the same. Pure.
 *
 * - The ":" opens at the start of the text or a line, or right after whitespace, "(", or another
 *   emoji; so `10:30`, `https://…`, `std::vector`, and `key:value` never open the list.
 * - The query is `[A-Za-z0-9_+-]`, starting with a letter, a digit, "+" or "-"; 2 to 32 characters
 *   open the list. A space ends it.
 */

export type EmojiTrigger = { start: number; query: string };

export const EMOJI_QUERY_MIN = 2;
export const EMOJI_QUERY_MAX = 32;
const QUERY_CHAR = /[A-Za-z0-9_+-]/;
const QUERY_FIRST = /[A-Za-z0-9+-]/;
/** A character that is part of an emoji (pictograph, skin tone, flag letter, VS16, ZWJ, keycap). */
const EMOJI_PART = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}️‍⃣]/u;

/** Whether a ":" at `index` may start a shortcode, judging by what comes before it. */
export function colonCanOpen(text: string, index: number) {
  if (index === 0) return true;
  const before = text[index - 1]!;
  if (/\s|\(/.test(before)) return true;
  // The code point ending right before the colon (a surrogate pair is two units).
  const code = text.codePointAt(index - 1)!;
  const point = code >= 0xdc00 && code <= 0xdfff && index >= 2 ? String.fromCodePoint(text.codePointAt(index - 2)!) : before;
  return EMOJI_PART.test(point);
}

/**
 * The ":query" ending at `caret`, or null. `min` is the shortest query that counts (2 opens the list;
 * 0 tells a caller that a shortcode could be starting, so the catalog can begin loading).
 */
export function findEmojiTrigger(text: string, caret: number, min = EMOJI_QUERY_MIN): EmojiTrigger | null {
  const limit = Math.max(0, caret - EMOJI_QUERY_MAX - 1);
  for (let index = caret - 1; index >= limit; index -= 1) {
    const char = text[index]!;
    if (char === ":") {
      const query = text.slice(index + 1, caret);
      if (query.length < min || (query && !QUERY_FIRST.test(query[0]!))) return null;
      return colonCanOpen(text, index) ? { start: index, query } : null;
    }
    if (!QUERY_CHAR.test(char)) return null;
  }
  return null;
}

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

/**
 * Whether `position` in a textarea's text is inside Markdown code: within a ``` fence (an odd number of
 * fence lines above it), or after an odd number of backticks on its own line.
 */
export function insideTextareaCode(text: string, position: number) {
  const before = text.slice(0, position);
  const lines = before.split("\n");
  const current = lines.pop() ?? "";
  const fences = lines.filter((line) => /^\s*(```|~~~)/.test(line)).length;
  if (fences % 2 === 1) return true;
  return (current.match(/`/g)?.length ?? 0) % 2 === 1;
}

/** The DOM id of the list's row `index` (EmojiSuggestList), for `aria-activedescendant`. */
export const emojiOptionId = (listId: string, index: number) => `${listId}-option-${index}`;

/** The text with `start`–`end` replaced by `insert`, and the caret right after it. */
export function insertAtCaret(text: string, start: number, end: number, insert: string) {
  const from = Math.max(0, Math.min(start, text.length));
  const to = Math.max(from, Math.min(end, text.length));
  return { text: `${text.slice(0, from)}${insert}${text.slice(to)}`, caret: from + insert.length };
}
