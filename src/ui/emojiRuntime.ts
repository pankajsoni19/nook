// The emoji chunk (docs/plan/EMOJI.md D1412): the generated catalog and what the composers need once
// it is here, loaded only through emojiData's loadEmojiRuntime(). The main chunk keeps just the
// trigger rule (emojiTrigger.ts) and the loader.
import file from "./emojiCatalog.json";
import { catalogFromFile, displayGlyph, EMOJI_SUGGEST_LIMIT, rankShortcodes, readSkinTone, rememberRecentEmoji, type CatalogFile } from "./emojiModel";
import type { EmojiSuggestRow } from "./EmojiSuggestList";

export { EmojiSuggestList } from "./EmojiSuggestList";

export const catalog = catalogFromFile(file as unknown as CatalogFile);

/** The `:shortcode` list's rows for `query`, in the person's skin tone (fewer on phones, D1413). */
export const suggestRows = (query: string, phone: boolean): EmojiSuggestRow[] => {
  const tone = readSkinTone();
  return rankShortcodes(query, catalog, phone ? EMOJI_SUGGEST_LIMIT.phone : EMOJI_SUGGEST_LIMIT.desktop).map((match) => ({ ...match, glyph: displayGlyph(match.emoji, tone) }));
};

export const isShortcode = (name: string) => catalog.byShortcode.has(name);

/** The glyph a completed `:name:` becomes (in the person's skin tone), or null for an unknown name. */
export function shortcodeGlyph(name: string) {
  const emoji = catalog.byShortcode.get(name);
  return emoji ? displayGlyph(emoji, readSkinTone()) : null;
}

/** Adds a pick or a conversion to recently used. */
export const rememberEmoji = (glyph: string) => { rememberRecentEmoji(glyph, undefined, undefined, catalog); };
