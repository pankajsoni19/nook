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
    // A real Backspace key (the editor's keymap runs undoInputRule).
    expect(await key(editor, "Backspace")).toBe(true);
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

// ---- T735: the rich editor's review and QA fixes ----

const { MentionSuggestion } = await import("../src/editor/mention");
const { useEditorEmojiPicker } = await import("../src/editor/useEditorEmojiPicker");
const { NoteEditor } = await import("../src/editor/NoteEditor");
type NoteEmojiControl = import("../src/editor/NoteEditor").NoteEmojiControl;

const CARD = "0b8f7c2e-4444-4444-8444-000000000077";
const ana = { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d11", displayName: "Ana Silva", avatarUrl: null, canRead: true };

/** People for the @mention picker (any query answers Ana), recorded; restored after the test. */
function mockMentions() {
  const queries: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/people/mentionable")) {
      queries.push(new URL(url, "http://nook.test").searchParams.get("q") ?? "");
      return new Response(JSON.stringify({ people: [ana] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { queries, restore: () => { globalThis.fetch = real; } };
}

function MentionEditor({ onReady }: { onReady: (editor: Editor) => void }) {
  const editor = useEditor({
    extensions: [...noteContentExtensions(), Markdown.configure({ markedOptions: markdownOptions }), EmojiSuggestion.configure({ onOpen: null }), MentionSuggestion.configure({ target: { kind: "card", id: CARD }, noun: "card" })],
    content: "",
    contentType: "markdown",
    immediatelyRender: false
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);
  return <EditorContent editor={editor} />;
}

/** A Tiptap host built only from useEditorEmojiPicker (the reuse path): `/emoji` and a toolbar button. */
function HookEditor({ onReady }: { onReady: (editor: Editor) => void }) {
  const emoji = useEditorEmojiPicker();
  const editor = useEditor({
    extensions: [...noteContentExtensions(), Markdown.configure({ markedOptions: markdownOptions }), SlashCommands, emoji.extension],
    content: "",
    contentType: "markdown",
    immediatelyRender: false
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);
  return <div><EditorContent editor={editor} />{emoji.element}</div>;
}

const mentionList = () => document.querySelector<HTMLElement>(".mention-list");
const pickerCell = (name: string) => document.querySelector<HTMLButtonElement>(`.emoji-picker-cell[aria-label="${name}"]`);
const pickerSearch = () => document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]');
/** A pointer press then a click, as a mouse does (the toolbar button keeps the editor's focus on mousedown). */
async function press(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    element.click();
  });
}

describe("T735 the rich editor's fixes", () => {
  test("@mention and emoji lists never show together: the nearer ':' wins; no mention search for a query with an emoji (review R4, R5)", async () => {
    const mentions = mockMentions();
    try {
      let editor: Editor | null = null;
      const view = await render(<MentionEditor onReady={(ready) => { editor = ready; }} />);
      await view.waitFor(() => editor);
      await act(async () => { editor!.commands.focus("end"); });
      await type(editor!, "hi @An");
      await view.waitFor(() => mentionList()?.textContent?.includes("Ana Silva"), 3000);
      await type(editor!, " :ta");
      await view.waitFor(() => list());
      await view.waitFor(() => mentionList() === null);
      expect(await key(editor!, "Enter")).toBe(true);
      await act(async () => { await Bun.sleep(250); });
      expect(list()).toBeNull();
      expect(mentionList()).toBeNull();
      expect(mentions.queries.some((query) => /\p{Extended_Pictographic}/u.test(query))).toBe(false);
    } finally {
      mentions.restore();
    }
  });

  test("an inline code span still being typed with a backtick: no list and no conversion (review R6)", async () => {
    const open = await mount();
    await act(async () => { open.editor.commands.focus("end"); });
    await type(open.editor, "x `a :ta");
    expect(list()).toBeNull();
    await type(open.editor, "da:");
    expect(text(open.editor)).toBe("x `a :tada:");
    await open.view.rerender(<div />);
    // Once the span is closed, the text after it converts as usual.
    const closed = await mount();
    await act(async () => { closed.editor.commands.focus("end"); });
    await type(closed.editor, "x `a` :tada:");
    expect(text(closed.editor)).toBe("x a 🎉");
  });

  test("/emoji places the picker at the caret after the slash text is gone (review R8), through useEditorEmojiPicker", async () => {
    let editor: Editor | null = null;
    const view = await render(<HookEditor onReady={(ready) => { editor = ready; }} />);
    await view.waitFor(() => editor);
    await act(async () => { editor!.commands.focus("end"); });
    // The slash menu opens at the start of a line: "ab", a new paragraph, then "/emo".
    await type(editor!, "ab");
    await key(editor!, "Enter");
    await type(editor!, "/emo");
    await view.waitFor(() => document.querySelector(".slash-menu"));
    const positions: number[] = [];
    const real = editor!.view.coordsAtPos.bind(editor!.view);
    editor!.view.coordsAtPos = (pos: number, side?: number) => { positions.push(pos); return real(pos, side); };
    expect(await key(editor!, "Enter")).toBe(true);
    await view.waitFor(() => pickerSearch());
    expect(text(editor!)).toBe("ab");
    // Every read of the caret came after "/emo" was deleted: position 5 is the empty second line (9 was after "/emo").
    expect(positions.length).toBeGreaterThan(0);
    expect(new Set(positions)).toEqual(new Set([5]));
    // Escape: closed, focus back in the editor at once, and a pick-less close leaves the text alone.
    await act(async () => { pickerSearch()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(pickerSearch()).toBeNull();
    expect(editor!.view.dom.contains(document.activeElement)).toBe(true);
  });

  test("the real NoteEditor: the toolbar control toggles the picker, focus returns at once, a pick goes in at the last selection, and /emoji opens it (QA Q5, Q6)", async () => {
    const control: { current: NoteEmojiControl | null } = { current: null };
    const states: boolean[] = [];
    function Host() {
      return <div>
        <button type="button" aria-label="Insert emoji" onMouseDown={(event) => event.preventDefault()} onClick={(event) => control.current?.toggle(event.currentTarget)}>☺</button>
        <NoteEditor markdown="Hello world" editable onChange={() => undefined} emojiControl={control} onEmojiPickerChange={(open) => states.push(open)} />
      </div>;
    }
    const view = await render(<Host />);
    const prose = await view.waitFor(() => document.querySelector<HTMLElement>(".ProseMirror"));
    await view.waitFor(() => control.current);
    // Tiptap keeps its editor on the editing element.
    const editor = (prose as unknown as { editor: Editor }).editor;
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Insert emoji"]')!;
    const inEditor = () => prose.contains(document.activeElement);
    // The caret after "Hello" (position 6).
    await act(async () => { editor.view.focus(); editor.commands.setTextSelection(6); });
    await press(button);
    await view.waitFor(() => pickerCell("rocket"));
    expect(states.at(-1)).toBe(true);
    expect(inEditor()).toBe(false);
    // A second press closes it, and focus is in the editor right away (no frame, no timer).
    await press(button);
    expect(pickerCell("rocket")).toBeNull();
    expect(inEditor()).toBe(true);
    expect(states.at(-1)).toBe(false);
    // Open again and pick: the rocket goes in at the editor's last selection; focus is back at once.
    await press(button);
    await view.waitFor(() => pickerCell("rocket"));
    await act(async () => { pickerCell("rocket")!.click(); });
    expect(pickerCell("rocket")).toBeNull();
    expect(inEditor()).toBe(true);
    expect(text(editor)).toBe("Hello🚀 world");
    expect(editor.state.selection.from).toBe(6 + "🚀".length);
    // The slash item opens the same picker at the caret; Escape gives the editor its focus back.
    await act(async () => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); });
    await key(editor, "Enter");
    await type(editor, "/emoj");
    await view.waitFor(() => document.querySelector(".slash-menu"));
    expect(await key(editor, "Enter")).toBe(true);
    const search = await view.waitFor(() => pickerSearch());
    expect(states.at(-1)).toBe(true);
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(pickerSearch()).toBeNull();
    expect(inEditor()).toBe(true);
    expect(text(editor)).toBe("Hello🚀 world");
    expect(editor.state.doc.childCount).toBe(2);
  });
});

describe("T736b text inserted several characters at once (EMOJI QA2)", () => {
  /** One input carrying several characters, as dictation, a text expander, or a burst of keys the browser reports at once. */
  async function insertAtOnce(editor: Editor, chunk: string) {
    await act(async () => {
      const { view } = editor;
      const { from, to } = view.state.selection;
      const handled = view.someProp("handleTextInput", (handler) => handler(view, from, to, chunk, () => view.state.tr.insertText(chunk, from, to)));
      if (!handled) view.dispatch(view.state.tr.insertText(chunk, from, to));
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  test("' :tada:' arriving as one input is kept as typed, in its paragraph, with nothing written elsewhere", async () => {
    const { editor } = await mount("first\n\nInline here");
    await act(async () => { editor.commands.setTextSelection(1 + "first".length); });
    await insertAtOnce(editor, " :tada:");
    // Before the fix the rule wrote at an inverted range: the paragraph split and the typed text was lost.
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).textContent).toBe("first :tada:");
    expect(editor.state.doc.child(1).textContent).toBe("Inline here");
    // ":tada:" as one input, with nothing before it in the insert, is not converted either (as a paste).
    await insertAtOnce(editor, ":tada:");
    expect(editor.state.doc.child(0).textContent).toBe("first :tada::tada:");
    // A closing colon typed on its own still converts.
    await type(editor, " :rocket:");
    expect(editor.state.doc.child(0).textContent).toBe("first :tada::tada: 🚀");
  });

  test("the list's layer is out of the flow before it is first measured (its first placement was at the viewport's left edge)", async () => {
    const appended: string[] = [];
    const append = document.body.appendChild;
    document.body.appendChild = function <T extends Node>(this: HTMLElement, node: T): T {
      if (node instanceof HTMLElement && node.classList.contains("emoji-suggest-popover-host")) appended.push(node.style.position);
      return append.call(this, node) as T;
    };
    try {
      const { view, editor } = await mount();
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "go :ta");
      await view.waitFor(() => list());
      expect(appended).toEqual(["absolute"]);
    } finally {
      document.body.appendChild = append;
    }
  });

  test("typing the closing colon over a selection still converts and replaces the selection", async () => {
    const { editor } = await mount("go :tadaX");
    const end = editor.state.doc.content.size - 1;
    await act(async () => { editor.commands.setTextSelection({ from: end - 1, to: end }); });
    await type(editor, ":");
    expect(text(editor)).toBe("go 🎉");
  });
});
