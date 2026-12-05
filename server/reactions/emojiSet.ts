import file from "./emojiShortcodes.json";
import { CURATED_SHORTCODES, isReactionKey, type ReactionKey } from "../../shared/reactions";

/**
 * The full emoji set for reaction targets that take it (docs/plan/MESSAGES.md §7.7, D1542, T777): the
 * shared catalog's shortcodes, generated with src/ui/emojiCatalog.json by scripts/buildEmojiCatalog.ts
 * (the production image has no src/, so the server keeps its own copy; tests/messagesReactions.test.ts
 * checks the two agree). A key is stored by the emoji's canonical shortcode, except that the 12
 * curated emoji keep their curated key, so one emoji is one chip however it was named.
 */

type ShortcodeFile = { cap: number; emoji: string[][] };

const canonicalOf = new Map<string, string>();
for (const codes of (file as ShortcodeFile).emoji) for (const code of codes) canonicalOf.set(code, codes[0]!);
const curatedOf = new Map<string, ReactionKey>(Object.entries(CURATED_SHORTCODES).map(([key, code]) => [code, key as ReactionKey]));

/** Every shortcode the catalog knows (aliases included). */
export const catalogShortcodeCount = () => canonicalOf.size;

/**
 * The key to store for `value` in a full-set target: a curated key as is, a catalog shortcode (any
 * alias) as its canonical name or, for the 12 curated emoji, their curated key. Null for anything else.
 */
export function fullSetKey(value: string): string | null {
  if (isReactionKey(value)) return value;
  const canonical = canonicalOf.get(value);
  if (!canonical) return null;
  return curatedOf.get(canonical) ?? canonical;
}

/** Whether a stored key is shown for a full-set target (a curated key, or a canonical catalog name). */
export const isFullSetKey = (value: string) => fullSetKey(value) === value;
