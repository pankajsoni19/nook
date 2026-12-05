import { describe, expect, test } from "bun:test";
import { colonCanOpen, findEmojiTrigger, insertAtCaret, insideTextareaCode } from "../src/ui/emojiTrigger";
import { findCompletedShortcode } from "../src/ui/emojiConvert";

/** The shared `:shortcode` trigger rules (src/ui/emojiTrigger.ts, docs/plan/EMOJI.md D1406, D1407). */

const at = (text: string) => findEmojiTrigger(text, text.length);
const known = new Set(["tada", "+1", "x", "smile"]);
const done = (text: string) => findCompletedShortcode(text, text.length, (name) => known.has(name));

describe("T710 the list opens", () => {
  test("at the start, after a space, a newline, '(', or another emoji, from two characters", () => {
    expect(at(":ta")).toEqual({ start: 0, query: "ta" });
    expect(at("party :tad")).toEqual({ start: 6, query: "tad" });
    expect(at("line\n:sm")).toEqual({ start: 5, query: "sm" });
    expect(at("tab\t:sm")).toEqual({ start: 4, query: "sm" });
    expect(at("(:ro")).toEqual({ start: 1, query: "ro" });
    expect(at("🎉:ro")).toEqual({ start: 2, query: "ro" });
    expect(at("👍🏽:ro")).toEqual({ start: 4, query: "ro" });
    expect(at("❤️:ro")).toEqual({ start: 2, query: "ro" });
    expect(at(":+1")).toEqual({ start: 0, query: "+1" });
    expect(at(":-1")).toEqual({ start: 0, query: "-1" });
    expect(at(":100")).toEqual({ start: 0, query: "100" });
    expect(at(":t")).toBeNull();
    expect(at(":")).toBeNull();
    // A shorter minimum tells a caller a shortcode could be starting (the catalog starts loading).
    expect(findEmojiTrigger(":", 1, 0)).toEqual({ start: 0, query: "" });
    // The caret in the middle of the text.
    expect(findEmojiTrigger("say :ta now", 7)).toEqual({ start: 4, query: "ta" });
  });
});

describe("T711 the list stays closed", () => {
  test("times, links, double colons, key:value, a space, a query that starts with _, or over 32 characters", () => {
    expect(at("10:30")).toBeNull();
    expect(at("at 10:30")).toBeNull();
    expect(at("https://x")).toBeNull();
    expect(at("https:xx")).toBeNull();
    expect(at("a::bc")).toBeNull();
    expect(at("std::vector")).toBeNull();
    expect(at("key:value")).toBeNull();
    expect(at(": smile")).toBeNull();
    expect(at(":smi le")).toBeNull();
    expect(at(":_ab")).toBeNull();
    expect(at(`:${"a".repeat(33)}`)).toBeNull();
    expect(at(`:${"a".repeat(32)}`)).toEqual({ start: 0, query: "a".repeat(32) });
    expect(colonCanOpen("x:", 1)).toBe(false);
    expect(colonCanOpen(" :", 1)).toBe(true);
  });
});

describe("T712 never inside textarea code", () => {
  test("inside a fence, or after an odd number of backticks on the line", () => {
    expect(insideTextareaCode("```\nconst a = :ta", 16)).toBe(true);
    expect(insideTextareaCode("```\ncode\n```\nnow :ta", 19)).toBe(false);
    expect(insideTextareaCode("~~~js\n:ta", 9)).toBe(true);
    expect(insideTextareaCode("see `:ta", 8)).toBe(true);
    expect(insideTextareaCode("see `a` :ta", 11)).toBe(false);
    expect(insideTextareaCode("`a`\n:ta", 7)).toBe(false);
    expect(insideTextareaCode("plain :ta", 9)).toBe(false);
  });
});

describe("T713 a completed shortcode", () => {
  test(":tada: at the caret is found; unknown names and bad positions are not", () => {
    expect(done(":tada:")).toEqual({ start: 0, end: 6, shortcode: "tada" });
    expect(done("Done :tada:")).toEqual({ start: 5, end: 11, shortcode: "tada" });
    expect(done("ok :+1:")).toEqual({ start: 3, end: 7, shortcode: "+1" });
    expect(done("no :x:")).toEqual({ start: 3, end: 6, shortcode: "x" });
    expect(done(":TADA:")).toEqual({ start: 0, end: 6, shortcode: "tada" });
    expect(done(":nope:")).toBeNull();
    expect(done("a:tada:")).toBeNull();
    expect(done("10:30:")).toBeNull();
    expect(done("::")).toBeNull();
    expect(done(":tada")).toBeNull();
    expect(done(":ta da:")).toBeNull();
    // The caret right after the colon is what counts.
    expect(findCompletedShortcode(":tada: more", 6, (name) => known.has(name))).toEqual({ start: 0, end: 6, shortcode: "tada" });
  });
});

describe("T715 insert at the caret", () => {
  test("replaces the range, keeps the text around it, and puts the caret after the emoji", () => {
    expect(insertAtCaret("go :ta now", 3, 6, "🎉")).toEqual({ text: "go 🎉 now", caret: 5 });
    expect(insertAtCaret("abc", 1, 1, "👍🏽")).toEqual({ text: "a👍🏽bc", caret: 5 });
    expect(insertAtCaret("", 0, 0, "🚀")).toEqual({ text: "🚀", caret: 2 });
    // A selection is replaced; out-of-range positions are clamped.
    expect(insertAtCaret("hello world", 6, 11, "🌍")).toEqual({ text: "hello 🌍", caret: 8 });
    expect(insertAtCaret("ab", 5, 9, "🚀")).toEqual({ text: "ab🚀", caret: 4 });
  });
});
