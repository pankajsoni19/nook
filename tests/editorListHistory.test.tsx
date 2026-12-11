/**
 * D1766: the rich editor's `:`, @ and `/` lists are history layers. Browser Back with a list open
 * closes the list and stays on the note (the typed text kept); Forward never reopens it (the entry
 * steps back off itself); a list closed any other way (a pick, Escape) pops its entry, so the next
 * Back leaves the note in one step. Rendered with happy-dom through @tiptap/react, as
 * tests/editorListAria.test.tsx.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { useEffect } from "react";
import type { Editor } from "@tiptap/core";
import { installDom, render, type Rendered } from "./support/dom";
import { withHistoryDepth } from "../src/appShellNavigation";

installDom("http://nook.test/notes/abc");

const { act } = await import("react");
const { EditorContent, useEditor } = await import("@tiptap/react");
const { Markdown } = await import("@tiptap/markdown");
const { markdownOptions, noteContentExtensions } = await import("../src/editor/extensions");
const { EmojiSuggestion } = await import("../src/editor/emoji");
const { MentionSuggestion } = await import("../src/editor/mention");
const { SlashCommands } = await import("../src/editor/slash");
const { isDialogSentinelState, popStateClosedDialog } = await import("../src/historyDialogs");
await import("../src/ui/emojiData").then((module) => module.loadEmojiCatalog());

const CARD = "0b8f7c2e-4444-4444-8444-000000000079";
const people = [{ id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d31", displayName: "Priya Rao", avatarUrl: null, canRead: true }];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.includes("/people/mentionable")) return new Response(JSON.stringify({ people }), { status: 200, headers: { "Content-Type": "application/json" } });
  return new Response("{}", { status: 404 });
}) as typeof fetch;
afterAll(() => { globalThis.fetch = realFetch; });

const noop = () => undefined;

/** The app's popstate handler: a layer first, else the page follows the URL (recorded). */
function TestEditor({ onReady, routes }: { onReady: (editor: Editor) => void; routes: string[] }) {
  const editor = useEditor({
    extensions: [...noteContentExtensions(), Markdown.configure({ markedOptions: markdownOptions }), EmojiSuggestion.configure({ onOpen: null }), MentionSuggestion.configure({ target: { kind: "card", id: CARD }, noun: "card" }), SlashCommands],
    content: "",
    contentType: "markdown",
    immediatelyRender: false
  });
  useEffect(() => { if (editor) onReady(editor); }, [editor, onReady]);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => { if (!popStateClosedDialog(event)) routes.push(window.location.pathname); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [routes]);
  return <EditorContent editor={editor} />;
}

/** The note the lists open on: /notes, then /notes/abc pushed over it (an entry this visit wrote). */
async function mount() {
  window.history.replaceState(withHistoryDepth({}, 0), "", "/notes");
  window.history.pushState(withHistoryDepth({}, 1), "", "/notes/abc");
  let editor: Editor | null = null;
  const routes: string[] = [];
  const view = await render(<TestEditor routes={routes} onReady={(ready) => { editor = ready; }} />);
  await view.waitFor(() => editor);
  await act(async () => { editor!.commands.focus("end"); });
  return { view, editor: editor! as Editor, routes };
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
const settle = () => act(async () => { await Bun.sleep(60); });

/** Browser Back or Forward, then whatever steps the app takes itself, until history is quiet. */
async function browser(view: Rendered, move: "back" | "forward") {
  let popped: () => void = noop;
  const onPop = () => popped();
  const nextPop = (ms: number) => new Promise<boolean>((resolve) => { const timer = setTimeout(() => resolve(false), ms); popped = () => { clearTimeout(timer); resolve(true); }; });
  window.addEventListener("popstate", onPop);
  try {
    await act(async () => {
      const first = nextPop(1000);
      if (move === "back") window.history.back(); else window.history.forward();
      if (!(await first)) return;
      while (await nextPop(400)) { /* the app stepped again */ }
    });
    await act(async () => { await Bun.sleep(0); });
  } finally {
    window.removeEventListener("popstate", onPop);
  }
  await view.waitFor(() => true);
}

const lists = {
  emoji: { trigger: ":smi", selector: ".emoji-suggest" },
  mention: { trigger: "@pr", selector: ".mention-popover-host" },
  slash: { trigger: "/hea", selector: ".slash-menu" }
} as const;

describe("an open list is a history layer (D1766)", () => {
  for (const [name, list] of Object.entries(lists)) {
    test(`${name}: Back closes the list and keeps the note and the text; Forward does not reopen it; the next Back leaves the note`, async () => {
      const { view, editor, routes } = await mount();
      await type(editor, list.trigger);
      await view.waitFor(() => document.querySelector(list.selector));
      expect(isDialogSentinelState(window.history.state)).toBe(true);
      await browser(view, "back");
      expect(document.querySelector(list.selector)).toBeNull();
      expect(window.location.pathname).toBe("/notes/abc");
      expect(routes).toEqual([]);
      expect(editor.getText()).toBe(list.trigger);
      // Forward: the list stays closed and the entry steps back off itself (no dead entry).
      await browser(view, "forward");
      await settle();
      expect(document.querySelector(list.selector)).toBeNull();
      expect(isDialogSentinelState(window.history.state)).toBe(false);
      expect(window.location.pathname).toBe("/notes/abc");
      expect(routes).toEqual([]);
      await browser(view, "back");
      expect(window.location.pathname).toBe("/notes");
      expect(routes).toEqual(["/notes"]);
      await view.unmount();
    });
  }

  test("a pick by Enter closes the list and pops its entry: Back after it leaves the note in one step", async () => {
    const { view, editor, routes } = await mount();
    await type(editor, ":smi");
    await view.waitFor(() => document.querySelector(".emoji-suggest"));
    await key(editor, "Enter");
    await view.waitFor(() => document.querySelector(".emoji-suggest") === null);
    expect(editor.getText()).not.toContain(":smi");
    await settle();
    expect(isDialogSentinelState(window.history.state)).toBe(false);
    await browser(view, "back");
    expect(window.location.pathname).toBe("/notes");
    expect(routes).toEqual(["/notes"]);
    await view.unmount();
  });

  test("Escape closes the @ list and pops its entry; typing on after a closed list pushes nothing", async () => {
    const { view, editor, routes } = await mount();
    await type(editor, "@pr");
    await view.waitFor(() => document.querySelector(".mention-popover-host"));
    const length = window.history.length;
    await key(editor, "Escape");
    await view.waitFor(() => document.querySelector(".mention-popover-host") === null);
    await settle();
    expect(isDialogSentinelState(window.history.state)).toBe(false);
    await type(editor, " plain words");
    await settle();
    expect(window.history.length).toBe(length);
    expect(isDialogSentinelState(window.history.state)).toBe(false);
    await browser(view, "back");
    expect(routes).toEqual(["/notes"]);
    await view.unmount();
  });
});
