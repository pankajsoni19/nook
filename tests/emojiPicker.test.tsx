import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { loadEmojiCatalog } from "../src/ui/emojiData";
import { displayGlyph, EMOJI_MAX_LENGTH, emojiGridMove, emojiLabel, emojiSections, findEmoji, searchEmoji, SKIN_TONES } from "../src/ui/emojiModel";
import { EmojiPicker, EmojiPickerPanel } from "../src/ui/EmojiPicker";

/**
 * The emoji picker (src/ui/EmojiPicker.tsx, docs/plan/EMOJI.md D1411): search, sections, grid keys, and
 * markup over the generated catalog (T726 search and Flags, T728 the agent editor's picker). Rendered
 * interaction (skin tone, insert mode) is in emojiClient.test.tsx, and the review fixes in
 * emojiFixes.test.tsx.
 */
const noop = () => undefined;
const catalog = await loadEmojiCatalog();

describe("labels", () => {
  test("names for labels; a glyph outside the catalog labels as itself", () => {
    expect(emojiLabel("🤖", catalog)).toBe("robot");
    expect(findEmoji("❤", catalog)?.glyph).toBe("❤️");
    expect(emojiLabel("👍🏽", catalog)).toBe("thumbs up");
    expect(emojiLabel("🐦‍🔥", catalog)).toBe("🐦‍🔥");
    // Before the catalog loads, a label is the glyph.
    expect(emojiLabel("🤖", null)).toBe("🤖");
  });
});

describe("T726 search and sections", () => {
  test("finds by name, by search word, and by shortcode; every word must match", () => {
    expect(searchEmoji("", catalog)).toEqual([]);
    expect(searchEmoji("   ", catalog)).toEqual([]);
    expect(searchEmoji("robot", catalog)[0]?.glyph).toBe("🤖");
    expect(searchEmoji("BOT", catalog).map((emoji) => emoji.glyph)).toContain("🤖");
    // A search word (tag) and a shortcode.
    expect(searchEmoji("celebration", catalog).map((emoji) => emoji.glyph)).toContain("🎉");
    expect(searchEmoji("tada", catalog)[0]?.glyph).toBe("🎉");
    expect(searchEmoji(":tada:", catalog)[0]?.glyph).toBe("🎉");
    expect(searchEmoji("+1", catalog)[0]?.glyph).toBe("👍");
    expect(searchEmoji("red heart", catalog)[0]?.glyph).toBe("❤️");
    expect(searchEmoji("cat", catalog).slice(0, 2).every((emoji) => emoji.name.toLowerCase().startsWith("cat") || emoji.shortcodes.includes("cat"))).toBe(true);
    expect(searchEmoji("zzzzqx", catalog)).toEqual([]);
    expect(searchEmoji("🚀", catalog).map((emoji) => emoji.glyph)).toEqual(["🚀"]);
    // Flags are searchable by country.
    expect(searchEmoji("japan", catalog).map((emoji) => emoji.glyph)).toContain("🇯🇵");
  });

  test("a query shows only results; none shows Recent (when any) then the nine categories, Flags last", () => {
    expect(emojiSections("rocket", [], catalog).map((section) => section.id)).toEqual(["results"]);
    const ids = emojiSections("", [], catalog).map((section) => section.id);
    expect(ids).toEqual(["smileys", "people", "nature", "food", "activities", "travel", "objects", "symbols", "flags"]);
    const flags = emojiSections("", [], catalog).at(-1)!;
    expect(flags.label).toBe("Flags");
    expect(flags.emoji.map((emoji) => emoji.glyph)).toContain("🇫🇷");
    const withRecent = emojiSections("", ["🚀", "not-an-emoji", "🤖", "👍🏽"], catalog);
    expect(withRecent[0]).toMatchObject({ id: "recent", label: "Recently used" });
    expect(withRecent[0]!.emoji.map((emoji) => emoji.glyph)).toEqual(["🚀", "🤖", "👍"]);
  });
});

describe("T728 the agent icon picker", () => {
  test("every glyph it offers fits the 16-unit icon limit, in every skin tone", () => {
    const sections = emojiSections("", [], catalog, EMOJI_MAX_LENGTH);
    const offered = sections.flatMap((section) => section.emoji);
    expect(offered.length).toBeGreaterThan(1500);
    for (const emoji of offered) expect(emoji.glyph.length).toBeLessThanOrEqual(EMOJI_MAX_LENGTH);
    // The panel draws each cell as displayGlyph(emoji, tone, maxLength): in every tone it still fits.
    for (const { tone } of SKIN_TONES) for (const emoji of offered) expect(displayGlyph(emoji, tone, EMOJI_MAX_LENGTH).length).toBeLessThanOrEqual(EMOJI_MAX_LENGTH);
    // The drawn sheet (default tone) offers only glyphs that fit.
    const markup = renderToStaticMarkup(<EmojiPickerPanel value="" sheet anchorRef={{ current: null }} containerRef={{ current: null }} title="Choose agent emoji" maxLength={EMOJI_MAX_LENGTH} onPick={noop} onClose={noop} />);
    const glyphs = [...markup.matchAll(/class="emoji-picker-cell"[^>]*><span aria-hidden="true">([^<]+)<\/span>/g)].map((match) => match[1]!);
    expect(glyphs.length).toBe(offered.length);
    for (const glyph of glyphs) expect(glyph.length).toBeLessThanOrEqual(EMOJI_MAX_LENGTH);
  });

  test("the trigger's markup is unchanged: a labelled button naming the current emoji; the picker renders only when open", () => {
    const set = renderToStaticMarkup(<EmojiPicker value="🚀" onChange={noop} label="Agent emoji" placeholder="🤖" />);
    expect(set).toBe('<span class="emoji-picker"><button type="button" class="emoji-picker-trigger" aria-haspopup="dialog" aria-expanded="false" aria-label="Agent emoji: rocket. Choose an emoji" title="Choose an emoji"><span aria-hidden="true">🚀</span></button></span>');
    const empty = renderToStaticMarkup(<EmojiPicker value="" onChange={noop} label="Agent emoji" placeholder="🤖" />);
    expect(empty).toBe('<span class="emoji-picker"><button type="button" class="emoji-picker-trigger empty" aria-haspopup="dialog" aria-expanded="false" aria-label="Agent emoji: none. Choose an emoji" title="Choose an emoji"><span class="emoji-picker-placeholder" aria-hidden="true">🤖</span></button></span>');
    // The trigger's styles are the ones the agent editor had (44 px, field border, 24 px glyph).
    const css = readFileSync(join(import.meta.dir, "..", "src", "ui", "emojiPicker.css"), "utf8");
    expect(css).toContain(".emoji-picker-trigger { width: 44px; height: 44px; display: grid; place-items: center; border: 1px solid var(--field-border); border-radius: var(--field-radius); padding: 0; background: var(--field-bg); color: #b4b4ba; font-size: 24px; line-height: 1; cursor: pointer; touch-action: manipulation; }");
  });

  test("the sheet has search, category jumps (Flags too), skin tone, named cells with the current one pressed, and Remove", () => {
    const ref = { current: null };
    const markup = renderToStaticMarkup(<EmojiPickerPanel value="🤖" sheet anchorRef={ref} containerRef={ref} title="Choose agent emoji" onPick={noop} onClose={noop} />);
    expect(markup).toContain('role="dialog" aria-modal="true" aria-label="Choose agent emoji"');
    expect(markup).toContain('aria-label="Search emoji"');
    expect(markup).toContain('aria-label="Animals &amp; nature"');
    expect(markup).toContain('aria-label="Flags"');
    expect(markup).toContain('role="radiogroup" aria-label="Skin tone"');
    expect(markup).toContain('role="radio" aria-checked="true" aria-label="Default skin tone"');
    expect(markup.match(/role="radio"/g)).toHaveLength(6);
    expect(markup).toContain('aria-label="robot" title="robot" aria-pressed="true"');
    expect(markup).toContain('aria-label="rocket" title="rocket" aria-pressed="false"');
    expect(markup).toContain("Remove emoji");
    // One tab stop in the grid.
    expect(markup.match(/emoji-picker-cell" tabindex="0"/g)).toHaveLength(1);
    const blank = renderToStaticMarkup(<EmojiPickerPanel value="" sheet anchorRef={ref} containerRef={ref} title="Choose agent emoji" onPick={noop} onClose={noop} />);
    expect(blank).not.toContain("Remove emoji");
  });

  test("the agent editor uses the picker and keeps the typed field with its limit (D91: no native select)", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "chat", "AgentsSettings.tsx"), "utf8");
    expect(source).toContain('<EmojiPicker value={icon} onChange={setIcon} label="Agent emoji"');
    expect(source).toContain('maxLength={16} autoComplete="off" placeholder="🤖" className="agents-icon-input"');
    const picker = readFileSync(join(import.meta.dir, "..", "src", "ui", "EmojiPicker.tsx"), "utf8");
    expect(picker).not.toMatch(/<select|window\.confirm|localStorage/);
    expect(picker).toContain("maxLength={EMOJI_MAX_LENGTH}");
  });
});

describe("T727 insert mode markup", () => {
  test("no current value, nothing pressed, no Remove", () => {
    const ref = { current: null };
    const markup = renderToStaticMarkup(<EmojiPickerPanel insert value="🤖" sheet anchorRef={ref} containerRef={ref} title="Insert emoji" onPick={noop} onClose={noop} />);
    expect(markup).toContain('aria-label="Insert emoji"');
    expect(markup).not.toContain("Remove emoji");
    expect(markup).not.toContain("aria-pressed");
  });
});

describe("grid keys", () => {
  // Two sections of 10 and 3 at 4 columns: rows [0-3] [4-7] [8-9] | [10-12].
  const sizes = [10, 3];
  test("arrows move by cell and by row, keeping the column and clamping to a short row", () => {
    expect(emojiGridMove(sizes, 4, 0, "ArrowRight")).toBe(1);
    expect(emojiGridMove(sizes, 4, 0, "ArrowLeft")).toBe(0);
    expect(emojiGridMove(sizes, 4, 9, "ArrowRight")).toBe(10);
    expect(emojiGridMove(sizes, 4, 12, "ArrowRight")).toBe(12);
    expect(emojiGridMove(sizes, 4, 1, "ArrowDown")).toBe(5);
    expect(emojiGridMove(sizes, 4, 7, "ArrowDown")).toBe(9);
    expect(emojiGridMove(sizes, 4, 9, "ArrowDown")).toBe(11);
    expect(emojiGridMove(sizes, 4, 11, "ArrowDown")).toBe(11);
    expect(emojiGridMove(sizes, 4, 12, "ArrowUp")).toBe(9);
    expect(emojiGridMove(sizes, 4, 2, "ArrowUp")).toBe(2);
    expect(emojiGridMove(sizes, 4, 6, "Home")).toBe(0);
    expect(emojiGridMove(sizes, 4, 6, "End")).toBe(12);
    expect(emojiGridMove(sizes, 4, 6, "Enter")).toBeNull();
    expect(emojiGridMove([0, 0], 4, 0, "ArrowDown")).toBeNull();
    expect(emojiGridMove([0, 5, 0, 2], 4, 4, "ArrowDown")).toBe(5);
  });
});
