import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { buildFilesFromInstalledPackage, buildFromInstalledPackage, CATALOG_PATH, EMOJI_VERSION_CAP, emojibaseSourceDir, SERVER_SHORTCODES_PATH } from "../scripts/buildEmojiCatalog";
import { loadEmojiCatalog } from "../src/ui/emojiData";
import {
  displayGlyph, EMOJI_RECENT_KEY, EMOJI_RECENT_MAX, EMOJI_SKIN_TONE_KEY, EMOJI_SUGGEST_LIMIT, findEmoji, rankShortcodes, readRecentEmoji, readSkinTone,
  rememberRecentEmoji, stripSkinTone, toneGlyph, writeSkinTone
} from "../src/ui/emojiModel";

/**
 * The emoji catalog and its model (docs/plan/EMOJI.md D1401–D1406, D1404): the generated file is fresh
 * (T707) and well formed (T708), skin tones (T709), the `:shortcode` ranking (T714), and the two
 * browser-local preferences (T716, T717).
 */

const catalog = await loadEmojiCatalog();
const byCode = (code: string) => catalog.byShortcode.get(code)?.glyph;

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
}
const failing = { getItem: () => { throw new Error("SecurityError"); }, setItem: () => { throw new Error("QuotaExceededError"); } };

// Resolved like an import, so a git worktree finds its parent checkout's install.
const sourceDir = emojibaseSourceDir();
const packageInstalled = sourceDir !== null && existsSync(join(sourceDir, "data.json"));

describe("T707 the checked-in catalog is a fresh build of the pinned package", () => {
  test.skipIf(!packageInstalled)("regenerating in memory gives the same file", () => {
    expect(buildFromInstalledPackage()).toBe(readFileSync(CATALOG_PATH, "utf8"));
  });

  test.skipIf(!packageInstalled)("and so is the server's shortcode copy (D1542)", () => {
    expect(buildFilesFromInstalledPackage()?.server).toBe(readFileSync(SERVER_SHORTCODES_PATH, "utf8"));
  });

  test("the package is a devDependency with an exact version", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    expect(pkg.dependencies["emojibase-data"]).toBeUndefined();
    expect(pkg.devDependencies["emojibase-data"]).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe("T708 catalog shape", () => {
  test("glyphs and shortcodes are unique, shortcodes are plain, every category has emoji", () => {
    expect(catalog.categories.map((category) => category.label)).toEqual(["Smileys", "People", "Animals & nature", "Food", "Activities", "Travel", "Objects", "Symbols", "Flags"]);
    for (const category of catalog.categories) {
      expect(category.emoji.length).toBeGreaterThan(50);
      expect(category.emoji.some((emoji) => emoji.glyph === category.icon)).toBe(true);
    }
    expect(catalog.all.length).toBeGreaterThan(1500);
    expect(new Set(catalog.all.map((emoji) => emoji.glyph)).size).toBe(catalog.all.length);
    const codes = catalog.all.flatMap((emoji) => emoji.shortcodes);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^[a-z0-9_+-]+$/);
    for (const emoji of catalog.all) {
      expect(emoji.shortcodes.length).toBeGreaterThan(0);
      expect(emoji.name.length).toBeGreaterThan(0);
      expect(emoji.glyph).not.toMatch(/[A-Za-z\s]/);
    }
  });

  test("nothing newer than the cap, no skin tone or hair components, no lone flag letters", () => {
    expect(EMOJI_VERSION_CAP).toBe(15);
    // 15.1 (phoenix, lime), 16.0 (face with bags under eyes): newer than the cap.
    for (const glyph of ["🐦‍🔥", "🍋‍🟩", "🫩"]) expect(findEmoji(glyph, catalog)).toBeUndefined();
    // 15.0 is in: shaking face, pink heart.
    expect(findEmoji("🫨", catalog)?.name).toBe("shaking face");
    expect(findEmoji("🩷", catalog)).toBeDefined();
    for (const glyph of ["🏻", "🦰", "🇦"]) expect(findEmoji(glyph, catalog)).toBeUndefined();
    expect(findEmoji("🇯🇵", catalog)?.name).toContain("Japan");
  });

  test("the shortcodes people expect resolve (GitHub's names first)", () => {
    expect(byCode("smile")).toBe("😄");
    expect(byCode("+1")).toBe("👍");
    expect(byCode("thumbsup")).toBe("👍");
    expect(byCode("tada")).toBe("🎉");
    expect(byCode("rocket")).toBe("🚀");
    expect(byCode("heart")).toBe("❤️");
    expect(byCode("x")).toBe("❌");
  });
});

describe("T709 skin tones", () => {
  test("a toned emoji takes the modifier after its first code point", () => {
    const thumbs = catalog.byShortcode.get("+1")!;
    expect(thumbs.toned).toBe(true);
    expect([1, 2, 3, 4, 5].map((tone) => displayGlyph(thumbs, tone as 1))).toEqual(["👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿"]);
    // U+FE0F after the first code point is dropped (☝️ → ☝🏽).
    const pointUp = catalog.byShortcode.get("point_up")!;
    expect(pointUp.glyph).toBe("☝️");
    expect(pointUp.toned).toBe(true);
    expect(displayGlyph(pointUp, 3)).toBe("☝🏽");
    // A ZWJ sequence keeps its tail (woman running: 🏃‍♀️ → 🏃🏾‍♀️).
    const running = findEmoji("🏃‍♀️", catalog)!;
    expect(running.toned).toBe(true);
    expect(displayGlyph(running, 4)).toBe("🏃🏾‍♀️");
    expect(toneGlyph("🏃‍♀️", 0)).toBe("🏃‍♀️");
  });

  test("untoned emoji, and two-person ones, stay as they are; stripping a tone finds the base", () => {
    const rocket = catalog.byShortcode.get("rocket")!;
    expect(rocket.toned).toBe(false);
    expect(displayGlyph(rocket, 5)).toBe("🚀");
    // People holding hands has two tones: offered in the default tone only (D1405).
    expect(findEmoji("🧑‍🤝‍🧑", catalog)?.toned).toBe(false);
    expect(stripSkinTone("👍🏽", catalog)).toBe("👍");
    expect(stripSkinTone("☝🏽", catalog)).toBe("☝️");
    expect(stripSkinTone("🏃🏾‍♀️", catalog)).toBe("🏃‍♀️");
    expect(findEmoji("👍🏿", catalog)?.name).toBe("thumbs up");
    // A toned glyph longer than a limit falls back to the default one.
    const running = findEmoji("🏃‍♀️", catalog)!;
    expect(displayGlyph(running, 4, running.glyph.length)).toBe(running.glyph);
  });
});

describe("T714 shortcode ranking", () => {
  const codes = (query: string, limit?: number) => rankShortcodes(query, catalog, limit).map((match) => match.shortcode);

  test("exact, then shortcode prefix (shorter first), then a word of the name, then anywhere", () => {
    expect(codes("tada")[0]).toBe("tada");
    const smi = codes("smi", 50);
    expect(smi[0]).toBe("smile");
    // Every shortcode-prefix match comes before the first name-word or substring match.
    const ranked = rankShortcodes("smi", catalog, 50);
    const firstOther = ranked.findIndex((match) => !match.shortcode.startsWith("smi"));
    expect(firstOther).toBeGreaterThan(0);
    expect(ranked.slice(firstOther).every((match) => !match.shortcode.startsWith("smi"))).toBe(true);
    // "party popper" is :tada:, found by a word of its name.
    expect(rankShortcodes("popper", catalog).map((match) => match.emoji.glyph)).toContain("🎉");
    // Substring of a shortcode.
    expect(codes("ocke", 50)).toContain("rocket");
    expect(codes("zzzzqx")).toEqual([]);
    expect(codes("")).toEqual([]);
  });

  test("the limit: 8 rows, 5 on phones", () => {
    expect(EMOJI_SUGGEST_LIMIT).toEqual({ desktop: 8, phone: 5 });
    expect(codes("a")).toHaveLength(8);
    expect(codes("a", EMOJI_SUGGEST_LIMIT.phone)).toHaveLength(5);
  });
});

describe("T716 recently used", () => {
  test("stores the default-tone glyph, newest first, deduplicated, capped", () => {
    const storage = memoryStorage();
    expect(readRecentEmoji(storage, catalog)).toEqual([]);
    rememberRecentEmoji("🚀", storage, undefined, catalog);
    rememberRecentEmoji("👍🏽", storage, undefined, catalog);
    expect(rememberRecentEmoji("🚀", storage, undefined, catalog)).toEqual(["🚀", "👍"]);
    expect(JSON.parse(storage.data.get(EMOJI_RECENT_KEY)!)).toEqual(["🚀", "👍"]);
    const many = catalog.categories[0]!.emoji.slice(0, EMOJI_RECENT_MAX + 4).map((emoji) => emoji.glyph);
    for (const glyph of many) rememberRecentEmoji(glyph, storage, undefined, catalog);
    expect(readRecentEmoji(storage, catalog)).toHaveLength(EMOJI_RECENT_MAX);
    expect(readRecentEmoji(storage, catalog)[0]).toBe(many.at(-1)!);
  });

  test("values stored by the old picker still read; junk is dropped; a non-catalog glyph is not remembered", () => {
    // The old table stored fully qualified glyphs; a missing U+FE0F or a toned glyph reads as the catalog's.
    expect(readRecentEmoji(memoryStorage({ [EMOJI_RECENT_KEY]: JSON.stringify(["🤖", "❤", "👍🏿"]) }), catalog)).toEqual(["🤖", "❤️", "👍"]);
    expect(readRecentEmoji(memoryStorage({ [EMOJI_RECENT_KEY]: "{not json" }), catalog)).toEqual([]);
    expect(readRecentEmoji(memoryStorage({ [EMOJI_RECENT_KEY]: "{\"a\":1}" }), catalog)).toEqual([]);
    expect(readRecentEmoji(memoryStorage({ [EMOJI_RECENT_KEY]: JSON.stringify([1, "🚀", "<b>x</b>", "🚀", "x".repeat(40)]) }), catalog)).toEqual(["🚀"]);
    const storage = memoryStorage();
    expect(rememberRecentEmoji("<img>", storage, undefined, catalog)).toEqual([]);
    expect(storage.data.size).toBe(0);
  });

  test("storage that throws still yields a working list for the session", () => {
    expect(readRecentEmoji(failing, catalog)).toEqual([]);
    expect(rememberRecentEmoji("🚀", failing, undefined, catalog)).toEqual(["🚀"]);
    expect(rememberRecentEmoji("🤖", failing, ["🚀"], catalog)).toEqual(["🤖", "🚀"]);
    expect(readRecentEmoji(null, catalog)).toEqual([]);
  });
});

describe("T717 skin tone preference", () => {
  test("reads and writes 0–5; junk and unavailable storage read as the default", () => {
    const storage = memoryStorage();
    expect(readSkinTone(storage)).toBe(0);
    expect(writeSkinTone(3, storage)).toBe(3);
    expect(storage.data.get(EMOJI_SKIN_TONE_KEY)).toBe("3");
    expect(readSkinTone(storage)).toBe(3);
    for (const junk of ["6", "-1", "2.5", "x", ""]) expect(readSkinTone(memoryStorage({ [EMOJI_SKIN_TONE_KEY]: junk }))).toBe(0);
    expect(readSkinTone(failing)).toBe(0);
    expect(writeSkinTone(4, failing)).toBe(4);
    expect(readSkinTone(null)).toBe(0);
    expect(writeSkinTone(2, null)).toBe(2);
  });
});
