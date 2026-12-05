// The curated reaction set (WAVES_18-20_SMALL.md D183), shared by the server and the client. Rows store
// the stable key; the glyph is looked up here, so a glyph can change with no data migration and
// nothing outside this table is ever accepted or rendered (T153).

export const REACTIONS = [
  { key: "thumbs_up", glyph: "👍", label: "Thumbs up" },
  { key: "thumbs_down", glyph: "👎", label: "Thumbs down" },
  { key: "heart", glyph: "❤️", label: "Heart" },
  { key: "laugh", glyph: "😂", label: "Laugh" },
  { key: "tada", glyph: "🎉", label: "Party" },
  { key: "eyes", glyph: "👀", label: "Eyes" },
  { key: "rocket", glyph: "🚀", label: "Rocket" },
  { key: "check", glyph: "✅", label: "Check" },
  { key: "fire", glyph: "🔥", label: "Fire" },
  { key: "thinking", glyph: "🤔", label: "Thinking" },
  { key: "pray", glyph: "🙏", label: "Thanks" },
  { key: "sad", glyph: "😢", label: "Sad" }
] as const;

export type ReactionKey = (typeof REACTIONS)[number]["key"];

export const REACTION_KEYS: readonly ReactionKey[] = REACTIONS.map((reaction) => reaction.key);

const byKey = new Map<string, (typeof REACTIONS)[number]>(REACTIONS.map((reaction) => [reaction.key, reaction]));

export function isReactionKey(value: unknown): value is ReactionKey {
  return typeof value === "string" && byKey.has(value);
}

export function reactionGlyph(key: ReactionKey) {
  return byKey.get(key)!.glyph;
}

export function reactionLabel(key: ReactionKey) {
  return byKey.get(key)!.label;
}

/** At most this many names per aggregate; `more` counts the rest (D186). */
export const REACTION_NAMES_MAX = 10;

/**
 * One emoji's reactions on one target, as the caller sees them. `names` are the other people who
 * reacted (never the caller: `reacted` says that), oldest first, at most 10; `more` counts the other
 * people beyond those. So `count = names.length + more + (reacted ? 1 : 0)`.
 */
export type ReactionAggregate<K extends string = ReactionKey> = { emoji: K; count: number; reacted: boolean; names: string[]; more: number };

/**
 * Which keys a reaction target takes (docs/plan/MESSAGES.md §7.7, D1542): `curated`, the 12 above
 * (every target but one); `full`, any emoji of the shared catalog by its canonical shortcode, plus the
 * curated keys (messages). Stored keys are `[a-z0-9_+-]`, 1–64 (migration 174).
 */
export type EmojiSet = "curated" | "full";

/**
 * The catalog's canonical shortcode for each curated glyph (tests/messagesReactions.test.ts checks it
 * against src/ui/emojiCatalog.json). A `full` target stores the curated key when one of these emoji
 * is picked by any of its names, so a message's 👍 is one chip whether it was sent as `thumbs_up`,
 * `+1` or `thumbsup`, and reactions stored before D1542 keep counting together with new ones.
 */
export const CURATED_SHORTCODES: Readonly<Record<ReactionKey, string>> = {
  thumbs_up: "+1", thumbs_down: "-1", heart: "heart", laugh: "joy", tada: "tada", eyes: "eyes",
  rocket: "rocket", check: "white_check_mark", fire: "fire", thinking: "thinking", pray: "pray", sad: "cry"
};
