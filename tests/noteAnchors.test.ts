import { describe, expect, test } from "bun:test";
import { ANCHOR_CONTEXT_MAX, ANCHOR_QUOTE_MAX, buildAnchor, locateAnchor, normalizeAnchor } from "../shared/noteAnchors";

/**
 * The note comment anchor matcher (docs/plan/NOTE_COMMENTS.md §3, D1431–D1432, T746): a quote with
 * context, matched on whitespace-collapsed text with offsets mapped back; the best context wins, ties go
 * to the first occurrence; no fuzzy matching (a removed quote is orphaned).
 */

const slice = (text: string, range: { start: number; end: number } | null) => range ? text.slice(range.start, range.end) : null;

describe("locateAnchor and buildAnchor (T746)", () => {
  test("T746: a unique quote is found at its offsets", () => {
    const text = "Plan\nWe ship the launch on Friday.\nThen we rest.";
    const range = locateAnchor(text, { quote: "the launch" });
    expect(range).toEqual({ start: text.indexOf("the launch"), end: text.indexOf("the launch") + "the launch".length });
  });

  test("T746: a repeated quote picks the occurrence whose context agrees; ties go to the first", () => {
    const text = "Alpha owns the budget. Beta owns the budget. Gamma owns the budget.";
    const second = text.indexOf("the budget", text.indexOf("Beta"));
    expect(locateAnchor(text, { quote: "the budget", prefix: "Beta owns ", suffix: ". Gamma" })).toEqual({ start: second, end: second + 10 });
    const third = text.lastIndexOf("the budget");
    expect(locateAnchor(text, { quote: "the budget", prefix: "Gamma owns " })).toEqual({ start: third, end: third + 10 });
    // Only the suffix: the third (". " then end of text) vs ". Beta"/". Gamma".
    expect(locateAnchor(text, { quote: "the budget", suffix: ". Gamma" })?.start).toBe(second);
    // No context: the first.
    expect(locateAnchor(text, { quote: "the budget" })?.start).toBe(text.indexOf("the budget"));
  });

  test("T746: whitespace runs, line breaks, and block boundaries count as one space, mapped back to the original", () => {
    const text = "First   line\n\n  second\tline   here";
    const range = locateAnchor(text, { quote: "line second line" });
    expect(range).not.toBeNull();
    expect(slice(text, range)).toBe("line\n\n  second\tline");
    // A quote stored with odd whitespace matches the same text.
    expect(slice(text, locateAnchor(text, { quote: "  line \n second  line " }))).toBe("line\n\n  second\tline");
  });

  test("T746: a quote across blocks is found, and a context across blocks still scores", () => {
    const text = "Heading\nParagraph one ends.\nParagraph two starts.";
    const anchor = buildAnchor(text, text.indexOf("ends."), text.indexOf("two") + 3)!;
    expect(anchor.quote).toBe("ends. Paragraph two");
    expect(anchor.prefix.endsWith("Paragraph one ")).toBe(true);
    expect(anchor.suffix.startsWith(" starts.")).toBe(true);
    expect(slice(text, locateAnchor(text, anchor))).toBe("ends.\nParagraph two");
  });

  test("T746: a removed or rewritten quote is orphaned (null), and re-attaches when the text returns", () => {
    const before = "The deadline is March 3.";
    const anchor = buildAnchor(before, before.indexOf("March"), before.indexOf("3") + 1)!;
    expect(anchor.quote).toBe("March 3");
    expect(locateAnchor("The deadline is April 9.", anchor)).toBeNull();
    // No fuzzy matching: a near miss is still an orphan.
    expect(locateAnchor("The deadline is march 3.", anchor)).toBeNull();
    expect(slice(before, locateAnchor(before, anchor))).toBe("March 3");
  });

  test("T746: a selection longer than 1000 characters keeps its first 1000; context is at most 64 each side", () => {
    const long = "word ".repeat(400);
    const text = `${"p".repeat(100)} ${long}${"s".repeat(100)}`;
    const start = 101;
    const anchor = buildAnchor(text, start, start + long.length)!;
    expect(anchor.quote.length).toBeLessThanOrEqual(ANCHOR_QUOTE_MAX);
    expect(anchor.quote.startsWith("word word")).toBe(true);
    expect(anchor.prefix.length).toBe(ANCHOR_CONTEXT_MAX);
    expect(anchor.suffix.length).toBeLessThanOrEqual(ANCHOR_CONTEXT_MAX);
    const range = locateAnchor(text, anchor)!;
    expect(range.start).toBe(start);
    const normal = normalizeAnchor({ quote: "x".repeat(5000), prefix: "a".repeat(500), suffix: "b".repeat(500) })!;
    expect(normal.quote.length).toBe(ANCHOR_QUOTE_MAX);
    expect(normal.prefix.length).toBe(ANCHOR_CONTEXT_MAX);
    expect(normal.suffix.length).toBe(ANCHOR_CONTEXT_MAX);
  });

  test("T746: an empty or whitespace-only selection makes no anchor; offsets out of range are clamped", () => {
    const text = "Hello   world";
    expect(buildAnchor(text, 5, 8)).toBeNull();
    expect(buildAnchor(text, 3, 3)).toBeNull();
    expect(normalizeAnchor({ quote: "  \n " })).toBeNull();
    expect(locateAnchor(text, { quote: "   " })).toBeNull();
    expect(buildAnchor(text, -5, 999)!.quote).toBe("Hello world");
    // A selection given backwards is the same selection.
    expect(buildAnchor(text, 13, 8)).toEqual(buildAnchor(text, 8, 13));
  });

  test("T746: a cut never splits a surrogate pair", () => {
    const emoji = "😀";
    const quote = `${"a".repeat(ANCHOR_QUOTE_MAX - 1)}${emoji}tail`;
    const normal = normalizeAnchor({ quote })!;
    expect(normal.quote).toBe("a".repeat(ANCHOR_QUOTE_MAX - 1));
    const prefix = `${emoji}${"b".repeat(ANCHOR_CONTEXT_MAX - 1)}`;
    expect(normalizeAnchor({ quote: "x", prefix })!.prefix).toBe("b".repeat(ANCHOR_CONTEXT_MAX - 1));
  });
});
