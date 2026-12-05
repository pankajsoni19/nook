import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { markdownOptions, noteContentExtensions } from "../src/editor/extensions";
import { commentAnchorsKey, commentAnchorsPlugin, commentAnchorsState } from "../src/editor/commentAnchors";
import { thread } from "./support/noteComments";

/**
 * The anchor highlights (D1433, D1434): decorations for open, located threads; `is-active` and
 * `is-flash` on one; recomputed as the document changes, so an edit before the quote keeps it
 * highlighted, an edit that removes it orphans it, and Undo brings it back. No DOM: EditorState only.
 */

const schema = getSchema(noteContentExtensions());
const manager = new MarkdownManager({ extensions: noteContentExtensions(), markedOptions: markdownOptions });
const docOf = (markdown: string) => ProseMirrorNode.fromJSON(schema, manager.parse(markdown));

const decorations = (state: EditorState) => {
  const set = commentAnchorsKey.getState(state)!.decorations as DecorationSet;
  return set.find().map((item) => ({ from: item.from, to: item.to, text: state.doc.textBetween(item.from, item.to), attrs: (item as unknown as { type: { attrs: Record<string, string> } }).type.attrs }));
};

const budget = thread({ anchor: { quote: "budget line", prefix: "The ", suffix: " for travel" } });
const resolved = thread({ resolved: true, anchor: { quote: "travel", prefix: "", suffix: "" } });
const orphan = thread({ anchor: { quote: "nowhere to be found", prefix: "", suffix: "" } });

function setup() {
  const plugin = commentAnchorsPlugin({});
  let state = EditorState.create({ doc: docOf("# Plan\n\nThe budget line for travel is closed.\n"), plugins: [plugin] });
  state = state.apply(state.tr.setMeta(commentAnchorsKey, { threads: [budget, resolved, orphan] }));
  return state;
}

describe("comment anchor decorations", () => {
  test("open located threads are highlighted with their id; resolved and orphaned are not", () => {
    const state = setup();
    const found = decorations(state);
    expect(found).toHaveLength(1);
    expect(found[0]!.text).toBe("budget line");
    expect(found[0]!.attrs["data-thread"]).toBe(budget.id);
    expect(found[0]!.attrs.class).toBe("note-comment-anchor");
    expect(commentAnchorsState(state)!.located.map((item) => item.id)).toEqual([budget.id]);
  });

  test("the active thread and the flash get their classes", () => {
    let state = setup();
    state = state.apply(state.tr.setMeta(commentAnchorsKey, { active: budget.id, flash: budget.id }));
    expect(decorations(state)[0]!.attrs.class).toBe("note-comment-anchor is-active is-flash");
    state = state.apply(state.tr.setMeta(commentAnchorsKey, { flash: null }));
    expect(decorations(state)[0]!.attrs.class).toBe("note-comment-anchor is-active");
  });

  test("an edit before the quote keeps it; deleting it orphans it; putting it back re-attaches", () => {
    let state = setup();
    // Typing at the start of the paragraph moves the quote.
    const paragraphStart = state.doc.child(0).nodeSize + 1;
    state = state.apply(state.tr.insertText("Now: ", paragraphStart));
    expect(decorations(state).map((item) => item.text)).toEqual(["budget line"]);
    // Delete "budget line".
    const at = state.doc.textBetween(0, state.doc.content.size, "\n").length;
    expect(at).toBeGreaterThan(0);
    const from = findText(state.doc, "budget line");
    const removed = state.apply(state.tr.delete(from, from + "budget line".length));
    expect(decorations(removed)).toHaveLength(0);
    // Undo, in effect: the same text again.
    const back = removed.apply(removed.tr.insertText("budget line", from));
    expect(decorations(back).map((item) => item.text)).toEqual(["budget line"]);
  });

  test("a selection change alone recomputes nothing", () => {
    const state = setup();
    const before = commentAnchorsKey.getState(state)!;
    const after = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3, 5)));
    expect(commentAnchorsKey.getState(after)).toBe(before);
  });

  test("quotes are only matched text and attributes, never HTML (T749)", () => {
    const html = thread({ anchor: { quote: "<b>x</b>", prefix: "", suffix: "" } });
    const plugin = commentAnchorsPlugin({});
    let state = EditorState.create({ doc: docOf("Plain <b>x</b> text\n"), plugins: [plugin] });
    state = state.apply(state.tr.setMeta(commentAnchorsKey, { threads: [html] }));
    const found = decorations(state);
    // Markdown keeps the tag as text or drops it; either way the decoration holds only an id and a class.
    for (const item of found) expect(Object.keys(item.attrs).sort()).toEqual(["class", "data-thread"]);
  });
});

function findText(doc: ProseMirrorNode, text: string) {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return found < 0;
    const index = node.text!.indexOf(text);
    if (index >= 0) found = pos + index;
    return false;
  });
  return found;
}
