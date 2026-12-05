/**
 * Builds src/ui/emojiCatalog.json from the pinned `emojibase-data` devDependency (docs/plan/EMOJI.md,
 * D1401–D1405). The app ships only the generated file, so nothing is fetched at run time.
 *
 *   bun --no-env-file scripts/buildEmojiCatalog.ts          # rewrite the catalog
 *   bun --no-env-file scripts/buildEmojiCatalog.ts --check  # exit 1 when the checked-in file is stale
 *
 * Updating: bump the pin in package.json, run this, review the diff.
 *
 * It also writes server/reactions/emojiShortcodes.json (docs/plan/MESSAGES.md §7.7, D1542): every
 * emoji's shortcodes, canonical first, so the server can check a message reaction's key without the
 * client chunk (the production image ships server/ and shared/ only). `--check` covers both files.
 *
 * Slack-style aliases (D1542): the `iamcal` preset (Slack's names, same pinned package) adds extra names
 * for the same emoji after GitHub's and emojibase's are given out, so no canonical name changes and no
 * name moves to another emoji; `:thumbsup:`, `:+1:` and `:thinking_face:` all work.
 *
 * One row per emoji: [glyph, name, shortcodes (space-separated), extra search words (space-separated),
 * 1 when the five single skin tones follow the simple rule (D1405) else 0]. Rows are grouped by the
 * picker's nine categories, in emojibase order.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** D1402: newer emoji draw as empty boxes on many current systems. */
export const EMOJI_VERSION_CAP = 15;

/** emojibase group number → the picker's category id; group 2 (skin tone and hair components) is left out. */
const GROUPS: Record<number, string> = { 0: "smileys", 1: "people", 3: "nature", 4: "food", 6: "activities", 5: "travel", 7: "objects", 8: "symbols", 9: "flags" };
/** The picker's order (the old table's, with Flags last). */
export const CATEGORY_ORDER = ["smileys", "people", "nature", "food", "activities", "travel", "objects", "symbols", "flags"] as const;

/** The fields of emojibase-data's `en/data.json` this script reads. */
type SourceEmoji = {
  label: string;
  hexcode: string;
  emoji: string;
  tags?: string[];
  group?: number;
  order?: number;
  version: number;
  skins?: Array<{ emoji: string; tone?: number | number[]; version: number }>;
};
/** emojibase-data's `en/shortcodes/*.json`: hexcode → one shortcode or several. */
type ShortcodeFile = Record<string, string | string[]>;

export type CatalogRow = [glyph: string, name: string, shortcodes: string, keywords: string, toned: 0 | 1];
export type EmojiCatalogFile = { cap: number; categories: Record<string, CatalogRow[]> };
/** The server's copy: one row per emoji that has shortcodes, canonical name first. */
export type ServerShortcodeFile = { cap: number; emoji: string[][] };

const SHORTCODE = /^[a-z0-9_+-]+$/;
const FE0F = 0xfe0f;
const list = (value: string | string[] | undefined) => value === undefined ? [] : Array.isArray(value) ? value : [value];

/** D1405: the glyph with skin tone `tone` (1–5) put after the first code point, dropping a U+FE0F there. */
export function tonedBySimpleRule(glyph: string, tone: number) {
  const points = [...glyph].map((char) => char.codePointAt(0)!);
  const rest = points.slice(1);
  if (rest[0] === FE0F) rest.shift();
  return String.fromCodePoint(points[0]!, 0x1f3fa + tone, ...rest);
}

function isSimplyToned(source: SourceEmoji) {
  const single = (source.skins ?? []).filter((skin) => typeof skin.tone === "number");
  if (single.length !== 5) return false;
  return single.every((skin) => skin.version <= EMOJI_VERSION_CAP && skin.emoji === tonedBySimpleRule(source.emoji, skin.tone as number));
}

/**
 * The catalog from emojibase's data and its `github` and `emojibase` shortcode presets, plus the
 * `iamcal` (Slack) preset as extra names when given (pure; the freshness test calls it).
 */
export function buildEmojiCatalog(data: readonly SourceEmoji[], github: ShortcodeFile, emojibase: ShortcodeFile, slack: ShortcodeFile = {}): EmojiCatalogFile {
  const kept = data
    .filter((item) => item.group !== undefined && GROUPS[item.group] !== undefined && item.version <= EMOJI_VERSION_CAP)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  // D1403: GitHub's names first, then emojibase's for emoji GitHub has none for; one emoji per shortcode.
  const taken = new Set<string>();
  const codes = new Map<string, string[]>();
  const claim = (hexcode: string, candidates: string[]) => {
    const mine = codes.get(hexcode) ?? [];
    for (const code of candidates) {
      const lower = code.toLowerCase();
      if (!SHORTCODE.test(lower) || taken.has(lower)) continue;
      taken.add(lower);
      mine.push(lower);
    }
    codes.set(hexcode, mine);
  };
  for (const item of kept) claim(item.hexcode, list(github[item.hexcode]));
  for (const item of kept) if (!codes.get(item.hexcode)?.length) claim(item.hexcode, list(emojibase[item.hexcode]));
  // D1542: Slack's names last, as extra names only (an emoji with no GitHub or emojibase name gets none from here either).
  for (const item of kept) if (codes.get(item.hexcode)?.length) claim(item.hexcode, list(slack[item.hexcode]));

  const categories: Record<string, CatalogRow[]> = Object.fromEntries(CATEGORY_ORDER.map((id) => [id, []]));
  const seen = new Set<string>();
  for (const item of kept) {
    if (seen.has(item.emoji)) continue;
    seen.add(item.emoji);
    const name = item.label.trim();
    const shortcodes = codes.get(item.hexcode) ?? [];
    // Search words the name and shortcodes do not already hold.
    const known = new Set([...name.toLowerCase().split(/[^a-z0-9+-]+/), ...shortcodes]);
    const keywords = [...new Set((item.tags ?? []).map((tag) => tag.toLowerCase().trim()).filter((tag) => tag && !known.has(tag)))];
    categories[GROUPS[item.group!]!]!.push([item.emoji, name, shortcodes.join(" "), keywords.join(" "), isSimplyToned(item) ? 1 : 0]);
  }
  return { cap: EMOJI_VERSION_CAP, categories };
}

/** The file's text: one row per line, so an update reads as a short diff. */
export function formatEmojiCatalog(catalog: EmojiCatalogFile) {
  const sections = Object.entries(catalog.categories).map(([id, rows]) =>
    `${JSON.stringify(id)}: [\n${rows.map((row) => `      ${JSON.stringify(row)}`).join(",\n")}\n    ]`);
  return `{\n  "cap": ${catalog.cap},\n  "categories": {\n    ${sections.join(",\n    ")}\n  }\n}\n`;
}

/** The server's file: `{cap, emoji: [[canonical, ...aliases], ...]}`, one emoji per line. */
export function formatServerShortcodes(catalog: EmojiCatalogFile) {
  const rows = Object.values(catalog.categories).flat().filter((row) => row[2]).map((row) => row[2].split(" "));
  return `{\n  "cap": ${catalog.cap},\n  "emoji": [\n${rows.map((codes) => `    ${JSON.stringify(codes)}`).join(",\n")}\n  ]\n}\n`;
}

const root = join(import.meta.dir, "..");
export const CATALOG_PATH = join(root, "src", "ui", "emojiCatalog.json");
export const SERVER_SHORTCODES_PATH = join(root, "server", "reactions", "emojiShortcodes.json");
/** The installed package's `en` folder (resolved like an import, so a worktree finds its parent's install), or null. */
export function emojibaseSourceDir(): string | null {
  try {
    return join(dirname(Bun.resolveSync("emojibase-data/package.json", root)), "en");
  } catch {
    return null;
  }
}

/** The catalog text from the installed package, or null when it is not installed (a production-only install). */
export function buildFromInstalledPackage(): string | null {
  const catalog = catalogFromInstalledPackage();
  return catalog ? formatEmojiCatalog(catalog) : null;
}

/** Both generated files' text from the installed package, or null when it is not installed. */
export function buildFilesFromInstalledPackage(): { catalog: string; server: string } | null {
  const catalog = catalogFromInstalledPackage();
  return catalog ? { catalog: formatEmojiCatalog(catalog), server: formatServerShortcodes(catalog) } : null;
}

function catalogFromInstalledPackage(): EmojiCatalogFile | null {
  const sourceDir = emojibaseSourceDir();
  if (!sourceDir) return null;
  let read: (path: string) => unknown;
  try {
    read = (path: string) => JSON.parse(readFileSync(join(sourceDir, path), "utf8"));
    read("data.json");
  } catch {
    return null;
  }
  return buildEmojiCatalog(read("data.json") as SourceEmoji[], read("shortcodes/github.json") as ShortcodeFile, read("shortcodes/emojibase.json") as ShortcodeFile,
    read("shortcodes/iamcal.json") as ShortcodeFile);
}

if (import.meta.main) {
  const files = buildFilesFromInstalledPackage();
  const text = files?.catalog ?? null;
  if (files === null || text === null) {
    console.error("emojibase-data is not installed: run bun install first");
    process.exit(2);
  }
  if (process.argv.includes("--check")) {
    const current = readFileSync(CATALOG_PATH, "utf8");
    let server = "";
    try { server = readFileSync(SERVER_SHORTCODES_PATH, "utf8"); } catch { /* missing counts as stale */ }
    if (current !== text || server !== files.server) {
      console.error("src/ui/emojiCatalog.json or server/reactions/emojiShortcodes.json is stale: run bun --no-env-file scripts/buildEmojiCatalog.ts");
      process.exit(1);
    }
    console.log("src/ui/emojiCatalog.json and server/reactions/emojiShortcodes.json are current");
  } else {
    writeFileSync(CATALOG_PATH, text);
    writeFileSync(SERVER_SHORTCODES_PATH, files.server);
    const catalog = JSON.parse(text) as EmojiCatalogFile;
    const rows = Object.values(catalog.categories).flat();
    console.log(`${rows.length} emoji, ${rows.reduce((sum, row) => sum + (row[2] ? row[2].split(" ").length : 0), 0)} shortcodes, ${rows.filter((row) => row[4]).length} with skin tones, ${Buffer.byteLength(text)} bytes`);
  }
}
