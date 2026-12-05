// Pure logic over the emoji catalog (emojiData): lookup, picker search, the `:shortcode` ranking
// (D1406), skin tones (D1405), and the two browser-local preferences, recently used and skin tone
// (D1404; every localStorage read and write may fail: a private window, blocked site data), plus the
// picker grid's arrow-key moves across sections that each start on a new row.
// It loads with the catalog (emojiRuntime.ts) or the picker, never in the main chunk.
import { emojiCatalogIfLoaded, emojiKey, type Emoji, type EmojiCatalog, type EmojiCategoryId } from "./emojiData";

/** The categories' labels and jump icons, in the picker's order. */
export const EMOJI_CATEGORY_META: ReadonlyArray<{ id: EmojiCategoryId; label: string; icon: string }> = [
  { id: "smileys", label: "Smileys", icon: "😀" },
  { id: "people", label: "People", icon: "👋" },
  { id: "nature", label: "Animals & nature", icon: "🐶" },
  { id: "food", label: "Food", icon: "🍎" },
  { id: "activities", label: "Activities", icon: "⚽" },
  { id: "travel", label: "Travel", icon: "✈️" },
  { id: "objects", label: "Objects", icon: "💡" },
  { id: "symbols", label: "Symbols", icon: "🔣" },
  { id: "flags", label: "Flags", icon: "🏁" }
];

/** One row of the generated file (scripts/buildEmojiCatalog.ts). */
export type CatalogRow = [glyph: string, name: string, shortcodes: string, keywords: string, toned: number];
export type CatalogFile = { cap: number; categories: Record<string, CatalogRow[]> };

/** The in-memory catalog from the generated file's rows. */
export function catalogFromFile(file: CatalogFile): EmojiCatalog {
  const byKey = new Map<string, Emoji>();
  const byShortcode = new Map<string, Emoji>();
  const all: Emoji[] = [];
  const categories = EMOJI_CATEGORY_META.map(({ id, label, icon }) => {
    const emoji = (file.categories[id] ?? []).map(([glyph, name, codes, keywords, toned]): Emoji => ({
      glyph, name, shortcodes: codes ? codes.split(" ") : [], keywords, toned: toned === 1
    }));
    for (const item of emoji) {
      all.push(item);
      if (!byKey.has(emojiKey(item.glyph))) byKey.set(emojiKey(item.glyph), item);
      for (const code of item.shortcodes) if (!byShortcode.has(code)) byShortcode.set(code, item);
    }
    return { id, label, icon, emoji };
  });
  return { categories, all, byKey, byShortcode };
}

export const EMOJI_RECENT_KEY = "mynotes.emoji.recent";
export const EMOJI_SKIN_TONE_KEY = "mynotes.emoji.skinTone";
export const EMOJI_RECENT_MAX = 16;
/** The agent icon's limit (server: z.string().max(16)); the agent picker offers only glyphs that fit. */
export const EMOJI_MAX_LENGTH = 16;
/** Rows in the `:shortcode` list (D1406): fewer on phones, where the OS keyboard has emoji too (D1413). */
export const EMOJI_SUGGEST_LIMIT = { desktop: 8, phone: 5 } as const;

export type SkinTone = 0 | 1 | 2 | 3 | 4 | 5;
/** The skin tone choices, default first (the labels Unicode uses). */
export const SKIN_TONES: ReadonlyArray<{ tone: SkinTone; label: string }> = [
  { tone: 0, label: "Default skin tone" },
  { tone: 1, label: "Light skin tone" },
  { tone: 2, label: "Medium-light skin tone" },
  { tone: 3, label: "Medium skin tone" },
  { tone: 4, label: "Medium-dark skin tone" },
  { tone: 5, label: "Dark skin tone" }
];

const MODIFIERS = /[\u{1F3FB}-\u{1F3FF}]/gu;

/** D1405: `glyph` in skin tone `tone`: the modifier after the first code point, dropping a U+FE0F there. Tone 0 is the glyph itself. */
export function toneGlyph(glyph: string, tone: SkinTone) {
  if (!tone) return glyph;
  const points = [...glyph].map((char) => char.codePointAt(0)!);
  const rest = points.slice(1);
  if (rest[0] === 0xfe0f) rest.shift();
  return String.fromCodePoint(points[0]!, 0x1f3fa + tone, ...rest);
}

/** What a cell or row shows: the emoji in `tone` when it takes tones (and the result fits `maxLength`), else its default glyph. */
export function displayGlyph(emoji: Emoji, tone: SkinTone, maxLength = Infinity) {
  if (!emoji.toned || !tone) return emoji.glyph;
  const toned = toneGlyph(emoji.glyph, tone);
  return toned.length <= maxLength ? toned : emoji.glyph;
}

/** The catalog entry for a glyph, ignoring a skin tone and a missing or extra U+FE0F; undefined for one outside the catalog. */
export function findEmoji(glyph: string, catalog: EmojiCatalog | null = emojiCatalogIfLoaded()): Emoji | undefined {
  if (!catalog || !glyph) return undefined;
  return catalog.byKey.get(emojiKey(glyph)) ?? catalog.byKey.get(emojiKey(glyph.replace(MODIFIERS, "")));
}

/** The default-tone glyph of a toned one (the catalog's spelling when known). */
export function stripSkinTone(glyph: string, catalog: EmojiCatalog | null = emojiCatalogIfLoaded()) {
  const bare = glyph.replace(MODIFIERS, "");
  return findEmoji(bare, catalog)?.glyph ?? bare;
}

/** A short accessible name: the catalog name, else the glyph itself (also while the catalog loads). */
export const emojiLabel = (glyph: string, catalog: EmojiCatalog | null = emojiCatalogIfLoaded()) => findEmoji(glyph, catalog)?.name ?? glyph;

/**
 * The picker's search: emoji whose name, search words, or shortcodes contain every word of `query`
 * (case-insensitive; ":tada:" counts as "tada"). An exact shortcode comes first, then shortcodes that
 * start with the query (shorter first), then names that start with it, then the rest. An empty query returns nothing (the caller shows the categories).
 */
export function searchEmoji(query: string, catalog: EmojiCatalog): Emoji[] {
  const trimmed = query.trim();
  const words = trimmed.toLowerCase().replace(/:/g, " ").split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    const typed = trimmed ? findEmoji(trimmed, catalog) : undefined;
    return typed ? [typed] : [];
  }
  const exact: Emoji[] = [];
  const prefixed: Array<{ emoji: Emoji; length: number }> = [];
  const first: Emoji[] = [];
  const rest: Emoji[] = [];
  const typed = findEmoji(trimmed, catalog);
  const single = words.length === 1 ? words[0]! : null;
  for (const emoji of catalog.all) {
    const haystack = `${emoji.name} ${emoji.keywords} ${emoji.shortcodes.join(" ")}`.toLowerCase();
    if (emoji !== typed && !words.every((word) => haystack.includes(word))) continue;
    if (emoji === typed || (single !== null && emoji.shortcodes.includes(single))) { exact.push(emoji); continue; }
    // A shortcode starting with the query ranks before fuzzy matches (`thu` → 👍, `pra` → 🙏), shorter first (D1542).
    const code = single === null ? undefined : emoji.shortcodes.filter((item) => item.startsWith(single)).sort((a, b) => a.length - b.length)[0];
    if (code !== undefined) prefixed.push({ emoji, length: code.length });
    else (emoji.name.toLowerCase().startsWith(words[0]!) ? first : rest).push(emoji);
  }
  // Array.prototype.sort is stable: equal lengths keep catalog order.
  return [...exact, ...prefixed.sort((a, b) => a.length - b.length).map((item) => item.emoji), ...first, ...rest];
}

export type ShortcodeMatch = { emoji: Emoji; shortcode: string };

/**
 * The `:shortcode` list for `query` (D1406): exact shortcode, shortcode prefix, a word of the name
 * starting with the query, then the query anywhere in a shortcode, the name, or the search words. Ties
 * keep the shorter shortcode, then catalog order. Each row names the shortcode that matched best.
 */
export function rankShortcodes(query: string, catalog: EmojiCatalog, limit: number = EMOJI_SUGGEST_LIMIT.desktop, recent: readonly string[] = []): ShortcodeMatch[] {
  const needle = query.toLowerCase();
  if (!needle || limit <= 0) return [];
  // Among equal ranks, the person's recently used emoji come first (newest first).
  const recentOrder = new Map(recent.map((glyph, index) => [glyph, index] as const));
  const recency = (emoji: Emoji) => recentOrder.get(emoji.glyph) ?? Infinity;
  const scored: Array<{ rank: number; order: number; match: ShortcodeMatch }> = [];
  catalog.all.forEach((emoji, order) => {
    if (!emoji.shortcodes.length) return;
    let rank = 4;
    let shortcode = emoji.shortcodes[0]!;
    for (const code of emoji.shortcodes) {
      const codeRank = code === needle ? 0 : code.startsWith(needle) ? 1 : code.includes(needle) ? 3 : 4;
      if (codeRank < rank || (codeRank === rank && code.length < shortcode.length && codeRank < 4)) { rank = codeRank; shortcode = code; }
    }
    if (rank > 2) {
      const name = emoji.name.toLowerCase();
      if (name.split(/[^a-z0-9+-]+/).some((word) => word.startsWith(needle))) rank = 2;
      else if (rank > 3 && (name.includes(needle) || emoji.keywords.includes(needle))) rank = 3;
    }
    if (rank < 4) scored.push({ rank, order, match: { emoji, shortcode } });
  });
  const byRecency = (a: { match: ShortcodeMatch }, b: { match: ShortcodeMatch }) => {
    const x = recency(a.match.emoji);
    const y = recency(b.match.emoji);
    return x === y ? 0 : x < y ? -1 : 1;
  };
  scored.sort((a, b) => a.rank - b.rank || byRecency(a, b) || (a.rank <= 1 ? a.match.shortcode.length - b.match.shortcode.length : 0) || a.order - b.order);
  return scored.slice(0, limit).map((item) => item.match);
}

type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): PreferenceStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A stored entry worth keeping: a short string, and a catalog emoji when the catalog is at hand. */
const recentEntry = (value: unknown, catalog: EmojiCatalog | null): string | null => {
  if (typeof value !== "string" || value.length === 0 || value.length > 32) return null;
  if (!catalog) return /[\p{L}\p{N}\s<>]/u.test(value) ? null : value;
  return findEmoji(value, catalog)?.glyph ?? null;
};

/**
 * The recently picked emoji, newest first, as default-tone glyphs (the picker draws them in the current
 * tone, D1405). Values stored by older versions (a toned glyph, a missing U+FE0F) still read; junk is
 * dropped; empty when storage is unavailable.
 */
export function readRecentEmoji(storage: PreferenceStorage | null = defaultStorage(), catalog: EmojiCatalog | null = emojiCatalogIfLoaded()): string[] {
  if (!storage) return [];
  try {
    const parsed: unknown = JSON.parse(storage.getItem(EMOJI_RECENT_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const glyphs = parsed.map((value) => recentEntry(value, catalog)).filter((value): value is string => value !== null);
    return [...new Set(glyphs)].slice(0, EMOJI_RECENT_MAX);
  } catch {
    return [];
  }
}

/** `glyph`'s default-tone form moved to the front of the recent list (deduplicated, capped), saved when storage allows. Returns the new list either way. */
export function rememberRecentEmoji(glyph: string, storage: PreferenceStorage | null = defaultStorage(), current?: readonly string[], catalog: EmojiCatalog | null = emojiCatalogIfLoaded()): string[] {
  const list = current ? [...current] : readRecentEmoji(storage, catalog);
  const base = catalog ? findEmoji(glyph, catalog)?.glyph : undefined;
  if (!base) return list;
  const next = [base, ...list.filter((item) => item !== base)].slice(0, EMOJI_RECENT_MAX);
  if (storage) {
    try { storage.setItem(EMOJI_RECENT_KEY, JSON.stringify(next)); } catch { /* Quota or blocked storage: the list lives for this session only. */ }
  }
  return next;
}

/** The chosen skin tone, 0 (default) when unset, junk, or storage is unavailable. */
export function readSkinTone(storage: PreferenceStorage | null = defaultStorage()): SkinTone {
  if (!storage) return 0;
  try {
    const raw = storage.getItem(EMOJI_SKIN_TONE_KEY);
    return raw !== null && /^[0-5]$/.test(raw) ? Number(raw) as SkinTone : 0;
  } catch {
    return 0;
  }
}

/** Saves the skin tone when storage allows; returns it either way (the choice holds for this session). */
export function writeSkinTone(tone: SkinTone, storage: PreferenceStorage | null = defaultStorage()): SkinTone {
  try { storage?.setItem(EMOJI_SKIN_TONE_KEY, String(tone)); } catch { /* Blocked storage. */ }
  return tone;
}

/** The sections the picker shows: search results, or Recent (when any) then every category. */
export type EmojiSection = { id: string; label: string; emoji: Emoji[] };

export function emojiSections(query: string, recent: readonly string[], catalog: EmojiCatalog, maxLength = Infinity): EmojiSection[] {
  const fits = (emoji: Emoji) => emoji.glyph.length <= maxLength;
  if (query.trim()) return [{ id: "results", label: "Results", emoji: searchEmoji(query, catalog).filter(fits) }];
  const recentEmoji = recent.map((glyph) => findEmoji(glyph, catalog)).filter((emoji): emoji is Emoji => emoji !== undefined && fits(emoji));
  return [
    ...(recentEmoji.length > 0 ? [{ id: "recent", label: "Recently used", emoji: [...new Set(recentEmoji)] }] : []),
    ...catalog.categories.map((category) => ({ id: category.id, label: category.label, emoji: category.emoji.filter(fits) }))
  ];
}

/** A grid row's height with its gap (emojiPicker.css), and a section heading's, for the placeholder size of a section off screen. */
export const EMOJI_ROW_HEIGHT = { popup: 40, sheet: 52 } as const;
export const EMOJI_SECTION_HEAD = 26;

/**
 * The inline style of a picker section: its estimated height while `content-visibility` skips it.
 * Only the block size (EMOJI QA Q1): `contain-intrinsic-size: auto <N>px` sets the width too, and the
 * shrink-to-fit popup then took a skipped section's height as its width (about 1,400 px).
 */
export function emojiSectionStyle(count: number, columns: number, rowHeight: number) {
  return { containIntrinsicBlockSize: `auto ${EMOJI_SECTION_HEAD + Math.ceil(count / Math.max(1, columns)) * rowHeight}px` };
}

/**
 * The scroll position that puts a section's top at the top of the picker's scrolling body (a category
 * jump, EMOJI QA Q2), from boxes measured on screen: with `content-visibility` a heading's
 * `offsetParent` is its own section, so offsets cannot be used. Clamped to what the body can scroll.
 */
export function emojiJumpScrollTop(body: { scrollTop: number; top: number; clientTop?: number; scrollHeight?: number; clientHeight?: number }, sectionTop: number) {
  const target = Math.round(body.scrollTop + sectionTop - body.top - (body.clientTop ?? 0));
  const max = body.scrollHeight !== undefined && body.clientHeight !== undefined ? Math.max(0, body.scrollHeight - body.clientHeight) : Infinity;
  return Math.max(0, Math.min(target, max));
}

/**
 * The focused cell after an arrow, Home, or End key in a grid of `columns` whose sections each
 * start a new row (`sizes` are the section lengths; cells are numbered across them). Up and Down
 * keep the column, clamped to a shorter row. Null for any other key.
 */
export function emojiGridMove(sizes: readonly number[], columns: number, from: number, key: string): number | null {
  const total = sizes.reduce((sum, size) => sum + size, 0);
  if (total === 0 || columns <= 0) return null;
  const rows: Array<{ start: number; length: number }> = [];
  let start = 0;
  for (const size of sizes) {
    for (let offset = 0; offset < size; offset += columns) rows.push({ start: start + offset, length: Math.min(columns, size - offset) });
    start += size;
  }
  const at = Math.min(Math.max(from, 0), total - 1);
  const row = rows.findIndex((item) => at >= item.start && at < item.start + item.length);
  const column = at - rows[row]!.start;
  const toRow = (index: number) => rows[index]!.start + Math.min(column, rows[index]!.length - 1);
  switch (key) {
    case "ArrowRight": return Math.min(at + 1, total - 1);
    case "ArrowLeft": return Math.max(at - 1, 0);
    case "ArrowDown": return row + 1 < rows.length ? toRow(row + 1) : at;
    case "ArrowUp": return row > 0 ? toRow(row - 1) : at;
    case "Home": return 0;
    case "End": return total - 1;
    default: return null;
  }
}
