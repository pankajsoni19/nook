import { CURATED_SHORTCODES, isReactionKey, REACTIONS, type ReactionAggregate, type ReactionKey } from "../../shared/reactions";
import { MESSAGE_LIMITS } from "../../shared/messages";
import { emojiKey, type EmojiCatalog } from "../ui/emojiData";

/**
 * Any emoji as a message reaction (docs/plan/MESSAGES.md §7.7, D1542). Pure. A stored key is one of
 * the 12 curated keys (`thumbs_up`) or a catalog emoji's canonical shortcode (`sparkles`); the glyph
 * is looked up in the curated table first, then the catalog. A pick from the emoji picker becomes the
 * key the server stores (the curated key for one of the 12, whatever name it was picked by), and a
 * skin-toned pick reacts with the base emoji.
 */

const curatedByCanonical = new Map<string, ReactionKey>(Object.entries(CURATED_SHORTCODES).map(([key, code]) => [code, key as ReactionKey]));
const curatedByGlyph = new Map<string, ReactionKey>(REACTIONS.map((reaction) => [emojiKey(reaction.glyph), reaction.key]));

/** Whether a key needs the emoji catalog to draw (not one of the 12). */
export const needsCatalog = (key: string) => !isReactionKey(key);

/** Whether any of these reactions needs the catalog (the row loads it before it can show the glyph). */
export const anyNeedsCatalog = (reactions: readonly ReactionAggregate<string>[]) => reactions.some((item) => needsCatalog(item.emoji));

/** A key's glyph: curated first, then the catalog (null while the catalog is not loaded, or for an unknown key). */
export function reactionGlyphOf(key: string, catalog: EmojiCatalog | null): string | null {
  if (isReactionKey(key)) return REACTIONS.find((reaction) => reaction.key === key)!.glyph;
  return catalog?.byShortcode.get(key)?.glyph ?? null;
}

/** A key's words for its chip's accessible name and tooltip: "Thumbs up", "sparkles". */
export function reactionNameOf(key: string, catalog: EmojiCatalog | null): string {
  if (isReactionKey(key)) return REACTIONS.find((reaction) => reaction.key === key)!.label;
  return catalog?.byShortcode.get(key)?.name ?? `:${key}:`;
}

/**
 * The key to react with for a glyph picked in the emoji picker: the base emoji (no skin tone), stored
 * as the curated key for one of the 12, else its canonical (first) shortcode. Null for a glyph the
 * catalog does not know.
 */
export function reactionKeyForGlyph(glyph: string, catalog: EmojiCatalog): string | null {
  const base = stripTone(glyph);
  const curated = curatedByGlyph.get(emojiKey(base));
  if (curated) return curated;
  const emoji = catalog.byKey.get(emojiKey(base));
  if (!emoji?.shortcodes.length) return null;
  const canonical = emoji.shortcodes[0]!;
  return curatedByCanonical.get(canonical) ?? canonical;
}

/** The glyph without a Fitzpatrick skin-tone modifier (U+1F3FB–U+1F3FF). */
export const stripTone = (glyph: string) => glyph.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");

/** The shortcode a chip's tooltip names (`:+1:` for the curated thumbs up, as Slack shows it). */
export const reactionShortcode = (key: string) => `:${isReactionKey(key) ? CURATED_SHORTCODES[key] : key}:`;

/** A new emoji would pass the per-message limit (20 distinct, D1542); an emoji already there can always be added to. */
export const reactionCapReached = (reactions: readonly ReactionAggregate<string>[], key: string) =>
  !reactions.some((item) => item.emoji === key) && reactions.length >= MESSAGE_LIMITS.reactionsPerMessage;

/** "👍 3: Asha and you. Press to remove yours." for any key. */
export function chipLabel(item: ReactionAggregate<string>, glyph: string | null, name: string, readOnly: boolean, people: string) {
  const base = `${glyph ?? name} ${item.count}: ${people}.`;
  if (readOnly) return base;
  return `${base} ${item.reacted ? "Press to remove yours." : "Press to add yours."}`;
}
