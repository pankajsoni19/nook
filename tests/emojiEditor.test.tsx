/**
 * Emoji in the rich editor (src/editor/emoji.tsx, docs/plan/EMOJI.md D1400, D1406, D1407), rendered
 * with happy-dom through @tiptap/react, as NoteEditor builds it: the `:shortcode` list and its pick
 * (T718), no list in code or after a digit (T719), the typed `:name:` conversion (T720), and the
 * slash item "Emoji" only where the editor can open the picker (T721).
 */
import { describe, expect, test } from "bun:test";
import { useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { installDom, render } from "./support/dom";

installDom("http://nook.test/notes");

const { act } = await import("react");
const { EditorContent, useEditor } = await import("@tiptap/react");
const { Markdown } = await import("@tiptap/markdown");
const { markdownOptions, noteContentExtensions } = await import("../src/editor/extensions");
const { SlashCommands } = await import("../src/editor/slash");
const { EmojiSuggestion } = await import("../src/editor/emoji");
const { loadEmojiCatalog } = await import("../src/ui/emojiData");
const { rankShortcodes } = await import("../src/ui/emojiModel");
const catalog = await loadEmojiCatalog();

function TestEditor({ markdown, onReady, onOpen }: { markdown: string; onReady: (editor: Editor) => void; onOpen: ((editor: Editor) => void) | null }) {
  const editor = useEditor({
    extensions: [...noteContentExtensions(), Markdown.configure({ markedOptions: markdownOptions }), SlashCommands, EmojiSuggestion.configure({ onOpen })],
    content: markdown,
    contentType: "markdown",
    immediatelyRender: false
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);
  return <EditorContent editor={editor} />;
}

async function mount(markdown = "", onOpen: ((editor: Editor) => void) | null = () => undefined) {
  let editor: Editor | null = null;
  const view = await render(<TestEditor markdown={markdown} onReady={(ready) => { editor = ready; }} onOpen={onOpen} />);
  await view.waitFor(() => editor);
  return { view, editor: editor! as Editor };
}

/** Types `text` at the selection one character at a time, as the keyboard does (input rules run). */
async function type(editor: Editor, text: string) {
  for (const char of text) {
    await act(async () => {
      const { view } = editor;
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (handler) => handler(view, from, to, char, () => view.state.tr.insertText(char, from, to)));
      if (!handled) view.dispatch(view.state.tr.insertText(char, from, to));
    });
  }
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
async function key(editor: Editor, name: string) {
  let handled = false;
  await act(async () => {
    const { view } = editor;
    handled = Boolean(view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }))));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return handled;
}
const list = () => document.querySelector<HTMLElement>(".emoji-suggest");
const text = (editor: Editor) => editor.state.doc.textContent;

describe("T718 the list in the rich editor", () => {
  test("typing ':ta' shows the list; arrows and Enter insert the emoji; the Markdown is the plain character", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "Ship it :t");
    expect(list()).toBeNull();
    await type(editor, "a");
    const shown = await view.waitFor(() => list());
    const expected = rankShortcodes("ta", catalog);
    expect(shown.querySelectorAll("[role=option]")).toHaveLength(expected.length);
    expect(shown.querySelector("[role=option]")!.getAttribute("aria-label")).toBe(`${expected[0]!.emoji.name}, :${expected[0]!.shortcode}:`);
    expect(await key(editor, "ArrowDown")).toBe(true);
    await view.waitFor(() => list()!.querySelectorAll("[role=option]")[1]!.getAttribute("aria-selected") === "true");
    expect(await key(editor, "Enter")).toBe(true);
    const glyph = expected[1]!.emoji.glyph;
    expect(text(editor)).toBe(`Ship it ${glyph}`);
    expect(editor.getMarkdown().trim()).toBe(`Ship it ${glyph}`);
    await view.waitFor(() => list() === null);
  });

  test("Escape closes the list and keeps that ':' closed; with no list, keys reach the editor", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, ":roc");
    await view.waitFor(() => list());
    expect(await key(editor, "Escape")).toBe(true);
    await view.waitFor(() => list() === null);
    await type(editor, "k");
    expect(list()).toBeNull();
    // No list open: Enter is the editor's (a new paragraph), not the list's.
    await key(editor, "Enter");
    expect(editor.state.doc.childCount).toBe(2);
    expect(text(editor)).toBe(":rock");
  });
});

describe("T719 no list in code, or after a digit", () => {
  test("a code block, inline code, and 10:30 never open it", async () => {
    const block = await mount("```\nconst a = 1\n```");
    await act(async () => { block.editor.commands.focus("end"); });
    await type(block.editor, " :tad");
    expect(list()).toBeNull();
    await block.view.rerender(<div />);

    const inline = await mount("see `abc` here");
    // Inside "abc" (the inline code mark).
    const position = inline.editor.state.doc.textContent.indexOf("b") + 1;
    await act(async () => { inline.editor.commands.setTextSelection(position + 1); });
    await type(inline.editor, " :tad");
    expect(list()).toBeNull();
    await inline.view.rerender(<div />);

    const time = await mount();
    await act(async () => { time.editor.commands.focus("end"); });
    await type(time.editor, "at 10:30");
    expect(list()).toBeNull();
  });
});

describe("T720 the :name: conversion", () => {
  test("typing ':tada:' converts; Backspace's undo brings the text back; unknown names stay", async () => {
    const { editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "Done :tada:");
    expect(text(editor)).toBe("Done 🎉");
    expect(editor.getMarkdown().trim()).toBe("Done 🎉");
    await act(async () => { editor.commands.undoInputRule(); });
    expect(text(editor)).toBe("Done :tada:");
    await type(editor, " :nope:");
    expect(text(editor)).toBe("Done :tada: :nope:");
  });

  test("not in a code block", async () => {
    const { editor } = await mount("```\nx\n```");
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, " :tada:");
    expect(text(editor)).toBe("x :tada:");
  });
});

describe("T721 the slash item Emoji", () => {
  const slashLabels = () => [...document.querySelectorAll(".slash-menu .slash-item span")].map((node) => node.textContent);

  test("offered when the editor has openEmojiPicker; picking it removes '/emoji' and opens the picker", async () => {
    const opened: Editor[] = [];
    const { view, editor } = await mount("", (target) => { opened.push(target); });
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "/emo");
    await view.waitFor(() => slashLabels().includes("Emoji"));
    expect(await key(editor, "Enter")).toBe(true);
    expect(opened).toEqual([editor]);
    expect(text(editor)).toBe("");
  });

  test("not offered without it (a host that cannot show the picker)", async () => {
    const { view, editor } = await mount("", null);
    expect("openEmojiPicker" in editor.commands).toBe(false);
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "/emo");
    await view.waitFor(() => document.querySelector(".slash-menu"));
    expect(slashLabels()).not.toContain("Emoji");
    await key(editor, "Escape");
  });
});
