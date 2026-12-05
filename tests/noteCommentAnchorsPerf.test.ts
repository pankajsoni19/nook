import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { markdownOptions, noteContentExtensions } from "../src/editor/extensions";
import { commentAnchorsKey, commentAnchorsPlugin } from "../src/editor/commentAnchors";
import { collapsedOf, docText, locateThreads } from "../src/notes/comments/model";
import { buildAnchor, collapseText, locateAnchor } from "../shared/noteAnchors";
import { cpuMs } from "./support/cpuTime";
import { thread } from "./support/noteComments";

/**
 * Review M1 and M3c of the note comments lane: anchors are located against a text collapsed once per
 * document version (not once per thread), within a frame's budget on a long note; and the seeded QA
 * note's highlights fall on the quoted characters.
 */

const schema = getSchema(noteContentExtensions());
const manager = new MarkdownManager({ extensions: noteContentExtensions(), markedOptions: markdownOptions });
const docOf = (markdown: string) => ProseMirrorNode.fromJSON(schema, manager.parse(markdown));

const decorations = (state: EditorState) => (commentAnchorsKey.getState(state)!.decorations as DecorationSet).find()
  .map((item) => ({ id: (item as unknown as { type: { attrs: Record<string, string> } }).type.attrs["data-thread"], text: state.doc.textBetween(item.from, item.to) }));

describe("review M1: locating anchors on a long note", () => {
  // About 100,000 characters in 500 paragraphs, each unique by its number.
  const paragraphs = Array.from({ length: 500 }, (_, index) => `Paragraph ${index} talks about   milestone ${index}, its owner, the budget, and what happens if hiring slips by a month or more; it repeats on purpose. ${"Filler words to make it longer. ".repeat(2)}`);
  const markdown = `# Long note\n\n${paragraphs.join("\n\n")}\n`;
  const doc = docOf(markdown);
  // 50 anchored threads spread over the note, each with context.
  const threads = Array.from({ length: 50 }, (_, index) => {
    const n = index * 10 + 3;
    return thread({ anchor: { quote: `milestone ${n}, its owner`, prefix: `Paragraph ${n} talks about `, suffix: ", the budget" } });
  });

  test("review M1: the collapsed text is the same as before, its maps included, and shared by every thread", () => {
    const text = " a \t b\n\n c  ";
    const collapsed = collapseText(text);
    expect(collapsed.text).toBe(" a b c ");
    expect([...collapsed.toOriginal]).toEqual([0, 1, 2, 5, 6, 9, 10]);
    expect([...collapsed.fromOriginal]).toEqual([0, 1, 2, 3, 3, 3, 4, 5, 5, 5, 6, 7, 7]);
    expect(collapseText(" x　y﻿").text).toBe(" x y ");
    expect(locateAnchor("one  two\nthree", { quote: "two three" })).toEqual({ start: 5, end: 14 });
    expect(buildAnchor("one  two\nthree", 5, 14)).toEqual({ quote: "two three", prefix: "one ", suffix: "" });
    const map = docText(doc);
    expect(collapsedOf(map)).toBe(collapsedOf(map));
  });

  test("review M1: 50 anchored threads on a 100k-character note are located in under 16 ms of CPU per edit", () => {
    expect(docText(doc).text.length).toBeGreaterThan(95_000);
    const plugin = commentAnchorsPlugin({});
    let state = EditorState.create({ doc, plugins: [plugin] });
    state = state.apply(state.tr.setMeta(commentAnchorsKey, { threads }));
    expect(commentAnchorsKey.getState(state)!.located).toHaveLength(50);
    // Warm up the JIT, then time keystrokes: each one rebuilds the text map and locates every thread.
    for (let index = 0; index < 5; index += 1) state = state.apply(state.tr.insertText("x", 3));
    const keystrokes = 20;
    const used = cpuMs(() => {
      for (let index = 0; index < keystrokes; index += 1) state = state.apply(state.tr.insertText("x", 3));
    });
    expect(commentAnchorsKey.getState(state)!.located).toHaveLength(50);
    // A 60 Hz frame is 16.7 ms; the locating (text map, one collapse, 50 matches, decorations) must fit in one.
    // Before the fix each thread collapsed the whole text again (about 315 ms per keystroke in the review).
    console.log(`review M1: ${(used / keystrokes).toFixed(2)} ms CPU per keystroke`);
    expect(used / keystrokes).toBeLessThan(16);
  });

  test("review M1: locateThreads gives the same ranges as matching each thread on its own", () => {
    const map = docText(doc);
    const located = locateThreads(map, threads);
    expect(located).toHaveLength(50);
    for (const item of located.slice(0, 5)) {
      const own = threads.find((candidate) => candidate.id === item.id)!;
      const range = locateAnchor(map.text, own.anchor!)!;
      expect(map.from[range.start]).toBe(item.from);
    }
  });
});

describe("review M3c: the QA seed's highlights", () => {
  test("review M3c: the quote \"The budget line\" with the travel suffix lights the second occurrence, whole words, not mid-word", () => {
    const long = "The quarterly roadmap sets out what the team will deliver, and every milestone depends on the hiring plan landing on time. If hiring slips by a month, the launch of the mobile app slips with it, and the partner integrations move to the following quarter, which pushes revenue recognition out as well.";
    const doc = docOf(`# Quarterly roadmap\n\nThis note collects the plan.\n\n## Goals\n\n${long}\n\n- Ship the comments panel for notes\n- Finish the onboarding redesign\n\n## Risks\n\nSupermegaextraordinarilylongunbrokenword appears here once.\n\nThe budget line for contractors is still open. The budget line for travel is closed.\n\n## Next steps\n\nAgree owners.\n`);
    const budget = thread({ anchor: { quote: "The budget line", prefix: "", suffix: " for travel is closed." } });
    const hiring = thread({ anchor: { quote: "the hiring plan landing on time", prefix: "every milestone depends on ", suffix: ". If hiring slips" } });
    const word = thread({ anchor: { quote: "Supermegaextraordinarilylongunbrokenword", prefix: "", suffix: "" } });
    const longQuote = thread({ anchor: { quote: long, prefix: "", suffix: "" } });
    let state = EditorState.create({ doc, plugins: [commentAnchorsPlugin({})] });
    state = state.apply(state.tr.setMeta(commentAnchorsKey, { threads: [budget, hiring, word, longQuote] }));
    const found = decorations(state);
    expect(found.find((item) => item.id === budget.id)!.text).toBe("The budget line");
    const paragraph = "The budget line for contractors is still open. The budget line for travel is closed.";
    let start = 0;
    state.doc.descendants((node, pos) => { if (node.isTextblock && node.textContent === paragraph) start = pos + 1; });
    const set = commentAnchorsKey.getState(state)!.decorations as DecorationSet;
    const budgetDecoration = set.find().find((item) => (item as unknown as { type: { attrs: Record<string, string> } }).type.attrs["data-thread"] === budget.id)!;
    expect(budgetDecoration.from - start).toBe(paragraph.lastIndexOf("The budget line"));
    expect(found.find((item) => item.id === hiring.id)!.text).toBe("the hiring plan landing on time");
    expect(found.find((item) => item.id === word.id)!.text).toBe("Supermegaextraordinarilylongunbrokenword");
  });
});
