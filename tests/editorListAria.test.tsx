/**
 * The rich editor's `:` and @ lists name themselves on the editable element, as the textarea versions
 * do (src/editor/suggestionAria.ts, D1704): `aria-autocomplete="list"` while editable; while a list is
 * open `aria-expanded="true"`, `aria-controls` = the listbox's id and `aria-activedescendant` = the
 * active option's id (an `option` inside that `listbox`), moved by the arrow keys; all three gone when
 * the list closes. Rendered with happy-dom through @tiptap/react, as tests/emojiEditor.test.tsx.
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
const { EmojiSuggestion } = await import("../src/editor/emoji");
const { MentionSuggestion } = await import("../src/editor/mention");
await import("../src/ui/emojiData").then((module) => module.loadEmojiCatalog());

const CARD = "0b8f7c2e-4444-4444-8444-000000000078";
const people = [
  { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d21", displayName: "Ana Silva", avatarUrl: null, canRead: true },
  { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d22", displayName: "Andrés Ruiz", avatarUrl: null, canRead: false },
  { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d23", displayName: "Anika Roy", avatarUrl: null, canRead: true }
];

function mockMentions() {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/people/mentionable")) return new Response(JSON.stringify({ people }), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return () => { globalThis.fetch = real; };
}

function TestEditor({ onReady, editable = true }: { onReady: (editor: Editor) => void; editable?: boolean }) {
  const editor = useEditor({
    extensions: [...noteContentExtensions(), Markdown.configure({ markedOptions: markdownOptions }), EmojiSuggestion.configure({ onOpen: null }), MentionSuggestion.configure({ target: { kind: "card", id: CARD }, noun: "card" })],
    content: "",
    contentType: "markdown",
    editable,
    immediatelyRender: false
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);
  return <EditorContent editor={editor} />;
}

async function mount(editable = true) {
  let editor: Editor | null = null;
  const view = await render(<TestEditor editable={editable} onReady={(ready) => { editor = ready; }} />);
  await view.waitFor(() => editor);
  return { view, editor: editor! as Editor };
}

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
  await act(async () => {
    const { view } = editor;
    view.someProp("handleKeyDown", (handler) => handler(view, new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const aria = (editor: Editor) => {
  const dom = editor.view.dom;
  return { expanded: dom.getAttribute("aria-expanded"), controls: dom.getAttribute("aria-controls"), active: dom.getAttribute("aria-activedescendant"), autocomplete: dom.getAttribute("aria-autocomplete") };
};
/** The option the editor points at: it exists, is an option of the listbox it controls, and is the selected one. */
function pointedOption(editor: Editor) {
  const { controls, active } = aria(editor);
  const list = document.getElementById(controls ?? "");
  const option = document.getElementById(active ?? "");
  expect(list?.getAttribute("role")).toBe("listbox");
  expect(option?.getAttribute("role")).toBe("option");
  expect(list!.contains(option)).toBe(true);
  expect(option!.getAttribute("aria-selected")).toBe("true");
  return option!;
}

describe("the rich editor's : list", () => {
  test("open: expanded, controls the listbox, points at the first option; arrows move it; Escape removes all three", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
    await type(editor, "Ship :sm");
    const list = await view.waitFor(() => document.querySelector<HTMLElement>(".emoji-suggest"));
    expect(aria(editor).expanded).toBe("true");
    expect(aria(editor).controls).toBe(list.id);
    const options = [...list.querySelectorAll("[role=option]")];
    expect(options.length).toBeGreaterThan(2);
    expect(pointedOption(editor)).toBe(options[0]!);
    await key(editor, "ArrowDown");
    await view.waitFor(() => aria(editor).active === options[1]!.id);
    expect(pointedOption(editor)).toBe(options[1]!);
    await key(editor, "ArrowUp");
    await key(editor, "ArrowUp");
    // Up from the first row wraps to the last, as the textarea list.
    await view.waitFor(() => aria(editor).active === options.at(-1)!.id);
    expect(pointedOption(editor)).toBe(options.at(-1)!);
    await key(editor, "Escape");
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
  });

  test("a pick closes the list and resets the editor; the next ':' opens with a fresh pointer", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, ":ta");
    await view.waitFor(() => document.querySelector(".emoji-suggest"));
    await key(editor, "ArrowDown");
    await key(editor, "Enter");
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(aria(editor).expanded).toBeNull();
    expect(aria(editor).controls).toBeNull();
    expect(aria(editor).active).toBeNull();
    await type(editor, " :ro");
    const list = await view.waitFor(() => document.querySelector<HTMLElement>(".emoji-suggest"));
    expect(aria(editor).controls).toBe(list.id);
    expect(pointedOption(editor)).toBe(list.querySelector("[role=option]")!);
    await key(editor, "Escape");
  });

  test("aria-autocomplete follows the editor's editable state: true → false → true (D1712)", async () => {
    const { editor } = await mount();
    expect(aria(editor).autocomplete).toBe("list");
    await act(async () => { editor.setEditable(false); });
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: null });
    await act(async () => { editor.setEditable(true); });
    expect(aria(editor).autocomplete).toBe("list");
    const readOnly = await mount(false);
    expect(aria(readOnly.editor).autocomplete).toBeNull();
  });

  test("each id the editor is given is in the document at the moment it is set (D1712)", async () => {
    const { view, editor } = await mount();
    const dom = editor.view.dom;
    const unresolved: string[] = [];
    const setAttribute = dom.setAttribute.bind(dom);
    dom.setAttribute = (name: string, value: string) => {
      if ((name === "aria-activedescendant" || name === "aria-controls") && !document.getElementById(value)) unresolved.push(`${name}=${value}`);
      setAttribute(name, value);
    };
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "Ship :sm");
    const list = await view.waitFor(() => document.querySelector<HTMLElement>(".emoji-suggest"));
    await view.waitFor(() => aria(editor).active !== null);
    await key(editor, "ArrowDown");
    await type(editor, "i");
    await view.waitFor(() => aria(editor).active !== null);
    expect(aria(editor).controls).toBe(list.id);
    expect(unresolved).toEqual([]);
    await key(editor, "Escape");
  });

  test("the editor becoming read-only closes an open list and clears its attributes; editable again, it stays closed (D1712)", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "Ship :sm");
    await view.waitFor(() => document.querySelector(".emoji-suggest"));
    await view.waitFor(() => aria(editor).active !== null);
    await act(async () => { editor.setEditable(false); });
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: null });
    await act(async () => { editor.setEditable(true); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(document.querySelector(".emoji-suggest")).toBeNull();
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
  });

  test("leaving the page (pagehide) closes the list, so a page restored from the back/forward cache shows none (D1712)", async () => {
    const { view, editor } = await mount();
    await act(async () => { editor.commands.focus("end"); });
    await type(editor, "Ship :sm");
    await view.waitFor(() => document.querySelector(".emoji-suggest"));
    await act(async () => { window.dispatchEvent(new Event("pagehide")); });
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
  });

  test("focus leaving the editor closes the list; a press on the list itself keeps it (D1712)", async () => {
    const { view, editor } = await mount();
    const outside = document.createElement("button");
    outside.textContent = "Elsewhere";
    document.body.appendChild(outside);
    try {
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "Ship :sm");
      const list = await view.waitFor(() => document.querySelector<HTMLElement>(".emoji-suggest"));
      // A press on the list (its scrollbar, padding): the editor's blur does not close it.
      await act(async () => {
        list.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        editor.view.dom.dispatchEvent(new FocusEvent("blur", { relatedTarget: null }));
      });
      await act(async () => { document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); await new Promise((resolve) => setTimeout(resolve, 5)); });
      expect(document.querySelector(".emoji-suggest")).not.toBeNull();
      expect(aria(editor).expanded).toBe("true");
      // Tab or a click elsewhere: closed, attributes gone.
      await act(async () => { editor.view.dom.dispatchEvent(new FocusEvent("blur", { relatedTarget: outside })); });
      await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
      expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
    } finally {
      outside.remove();
    }
  });
});

describe("the rich editor's @ list", () => {
  test("open: expanded, controls the listbox, points at the first person who can read; arrows skip the greyed one; Escape removes all three", async () => {
    const restore = mockMentions();
    try {
      const { view, editor } = await mount();
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "hi @An");
      const list = await view.waitFor(() => document.querySelector<HTMLElement>(".mention-list")?.querySelectorAll("[role=option]").length === 3 ? document.querySelector<HTMLElement>(".mention-list") : null, 3000);
      await view.waitFor(() => aria(editor).active !== null);
      expect(aria(editor).expanded).toBe("true");
      expect(aria(editor).controls).toBe(list!.id);
      const options = [...list!.querySelectorAll("[role=option]")];
      expect(pointedOption(editor)).toBe(options[0]!);
      await key(editor, "ArrowDown");
      // Andrés cannot read the card (aria-disabled): the pointer goes to Anika.
      await view.waitFor(() => aria(editor).active === options[2]!.id);
      expect(pointedOption(editor).textContent).toContain("Anika Roy");
      await key(editor, "ArrowUp");
      await view.waitFor(() => aria(editor).active === options[0]!.id);
      await key(editor, "Escape");
      await view.waitFor(() => document.querySelector(".mention-list") === null);
      expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
    } finally {
      restore();
    }
  });

  test("typing on keeps the rows and the active option while the next people load (D1712)", async () => {
    const restore = mockMentions();
    try {
      const { view, editor } = await mount();
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "@An");
      await view.waitFor(() => aria(editor).active !== null, 3000);
      const before = aria(editor).active;
      // One more letter: TipTap reports loading with no people for its 120 ms debounce.
      await type(editor, "a");
      expect(aria(editor).active).toBe(before);
      expect(pointedOption(editor).textContent).toContain("Ana Silva");
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      expect(aria(editor).active).toBe(before);
      await view.waitFor(() => document.querySelector(".mention-list [role=option]") !== null && aria(editor).active !== null, 3000);
      pointedOption(editor);
      await key(editor, "Escape");
    } finally {
      restore();
    }
  });

  test("a blur to elsewhere closes the @ list too", async () => {
    const restore = mockMentions();
    try {
      const { view, editor } = await mount();
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "@An");
      await view.waitFor(() => aria(editor).active !== null, 3000);
      await act(async () => { editor.view.dom.dispatchEvent(new FocusEvent("blur", { relatedTarget: document.body })); });
      await view.waitFor(() => document.querySelector(".mention-list") === null);
      expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
    } finally {
      restore();
    }
  });

  test("a pick inserts the mention and resets the editor's attributes", async () => {
    const restore = mockMentions();
    try {
      const { view, editor } = await mount();
      await act(async () => { editor.commands.focus("end"); });
      await type(editor, "@An");
      await view.waitFor(() => aria(editor).active !== null, 3000);
      await key(editor, "Enter");
      await view.waitFor(() => document.querySelector(".mention-list") === null);
      expect(editor.getMarkdown()).toContain(`@[Ana Silva](user:${people[0]!.id})`);
      expect(aria(editor)).toEqual({ expanded: null, controls: null, active: null, autocomplete: "list" });
    } finally {
      restore();
    }
  });
});
