// The emoji chunk (docs/plan/EMOJI.md D1412): the generated catalog and what the composers need once
// it is here, loaded only through emojiData's loadEmojiRuntime(). The main chunk keeps just the
// trigger rule (emojiTrigger.ts) and the loader.
import file from "./emojiCatalog.json";
import { catalogFromFile, displayGlyph, EMOJI_SUGGEST_LIMIT, rankShortcodes, readRecentEmoji, readSkinTone, rememberRecentEmoji, type CatalogFile } from "./emojiModel";
import type { EmojiSuggestRow } from "./EmojiSuggestList";
import { findCompletedShortcode, fitsMaxLength } from "./emojiConvert";
import { insertAtCaret, insideTextareaCode } from "./emojiTrigger";

export { EmojiSuggestList } from "./EmojiSuggestList";
export { EmojiTextareaList } from "./EmojiTextareaList";
export { emojiSuggestRenderer } from "../editor/emojiSuggestRender";
export { applyShortcodeRule, blocksMention, editorSuggestionMatch, openBacktickBefore, shortcodeRuleMatch } from "../editor/emojiEditorRules";
export { insertWithin } from "./emojiConvert";

export const catalog = catalogFromFile(file as unknown as CatalogFile);

/** The `:shortcode` list's rows for `query`, in the person's skin tone (fewer on phones, D1413); recently used first among equals. */
export const suggestRows = (query: string, phone: boolean): EmojiSuggestRow[] => {
  const tone = readSkinTone();
  const recent = readRecentEmoji(undefined, catalog);
  return rankShortcodes(query, catalog, phone ? EMOJI_SUGGEST_LIMIT.phone : EMOJI_SUGGEST_LIMIT.desktop, recent).map((match) => ({ ...match, glyph: displayGlyph(match.emoji, tone) }));
};

export const isShortcode = (name: string) => catalog.byShortcode.has(name);

/** The glyph a completed `:name:` becomes (in the person's skin tone), or null for an unknown name. */
export function shortcodeGlyph(name: string) {
  const emoji = catalog.byShortcode.get(name);
  return emoji ? displayGlyph(emoji, readSkinTone()) : null;
}

/** Adds a pick or a conversion to recently used. */
export const rememberEmoji = (glyph: string) => { rememberRecentEmoji(glyph, undefined, undefined, catalog); };

/**
 * A textarea's typed closing colon at `caret` that completes a known `:name:` (D1407): the text with it
 * converted and the caret after the emoji (remembered as recently used), or null: not a known name,
 * inside Markdown code, or past `maxLength` (review R7).
 */
export function convertTyped(text: string, caret: number, maxLength?: number) {
  if (insideTextareaCode(text, caret - 1)) return null;
  const done = findCompletedShortcode(text, caret, isShortcode);
  const glyph = done && shortcodeGlyph(done.shortcode);
  const next = done && glyph ? insertAtCaret(text, done.start, done.end, glyph) : null;
  if (!glyph || !next || !fitsMaxLength(next.text, text, maxLength)) return null;
  rememberEmoji(glyph);
  return next;
}
