/**
 * Review and QA fixes for emoji (docs/plan/EMOJI.md §4, T732–T734, T736), rendered with happy-dom:
 * the picker's size, category jumps, Back, and the phone sheet's Close (T732); a chunk that fails to
 * load never reloads or crashes (T733); the textarea's list and button after the host changes the
 * text, with an @mention query, at a length limit, and focus coming back at once (T734); and the
 * pieces a new composer reuses (T736). The rich editor's fixes are T735 in emojiEditor.test.tsx.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { useEffect, useRef, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { captureToasts, installDom, render } from "./support/dom";

installDom("http://nook.test/tasks");

const repo = join(import.meta.dir, "..");
const { act } = await import("react");
const emojiData = await import("../src/ui/emojiData");
const { loadEmojiCatalog, loadEmojiRuntime, setEmojiRuntimeImportForTests, EMOJI_LOAD_FAILED, EMOJI_RETRY_MS } = emojiData;
const { EMOJI_RECENT_KEY, EMOJI_ROW_HEIGHT, EMOJI_SECTION_HEAD, emojiJumpScrollTop, emojiSectionStyle, rankShortcodes } = await import("../src/ui/emojiModel");
const { insideTextareaCode } = await import("../src/ui/emojiTrigger");
const { EMOJI_NO_ROOM, fitsMaxLength } = await import("../src/ui/emojiConvert");
const { popoverPlace } = await import("../src/ui/caretPopover");
const { caretPopoverPlace, caretPopoverStyle } = await import("../src/ui/EmojiTextareaList");
const { MentionTextarea } = await import("../src/ui/mentions/MentionTextarea");
const { EmojiPickerPanel } = await import("../src/ui/EmojiPicker");
const { EmojiInsertButton } = await import("../src/ui/EmojiInsertButton");
const { LazyEmojiPickerPanel, setEmojiPanelImportForTests } = await import("../src/ui/emojiPickerLazy");
const { useEmojiTextarea } = await import("../src/ui/emojiTextarea");
const chunkReload = await import("../src/chunkReload");
const { popStateClosedDialog } = await import("../src/historyDialogs");
const catalog = await loadEmojiCatalog();

const CARD = "0b8f7c2e-4444-4444-8444-000000000077";
const ana = { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d11", displayName: "Ana Silva", avatarUrl: null, canRead: true };

// People for the @mention picker; every query is recorded.
let mentionQueries: string[] = [];
let realFetch: typeof fetch;
beforeEach(() => {
  mentionQueries = [];
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/people/mentionable")) {
      mentionQueries.push(new URL(url, "http://nook.test").searchParams.get("q") ?? "");
      return new Response(JSON.stringify({ people: [ana] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
// Restored after each test, before the DOM goes away; the width, storage, and loaders too.
const width = 1280;
afterEach(() => {
  globalThis.fetch = realFetch;
  window.localStorage.clear();
  (window as unknown as { innerWidth: number }).innerWidth = width;
  setEmojiPanelImportForTests(null);
  chunkReload.resetChunkReloadForTests();
});

const textarea = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const emojiList = () => document.querySelector<HTMLElement>(".emoji-suggest");
const mentionList = () => document.querySelector<HTMLElement>(".mention-list");
const cell = (name: string) => document.querySelector<HTMLButtonElement>(`.emoji-picker-cell[aria-label="${name}"]`);
const insertButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="Insert emoji"]')!;
const setValue = (element: HTMLTextAreaElement, value: string) => Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);

async function type(text: string, inputType = "insertText") {
  const element = textarea();
  const chunks = inputType === "insertText" ? [...text] : [text];
  for (const chunk of chunks) {
    await act(async () => {
      const start = element.selectionStart;
      const next = `${element.value.slice(0, start)}${chunk}${element.value.slice(element.selectionEnd)}`;
      setValue(element, next);
      element.setSelectionRange(start + chunk.length, start + chunk.length);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data: chunk }));
    });
  }
}
async function key(name: string, options: KeyboardEventInit = {}) {
  await act(async () => { textarea().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...options })); });
}
/** A pointer press then a click, as a mouse does. */
async function press(element: Element) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    (element as HTMLElement).click();
  });
}

/** A comment box as the hosts build it: MentionTextarea, the emoji button, ⌘Enter sends and clears. */
function CommentHost({ target = null, maxLength, initial = "", hostKeys = [], disabled = false }: { target?: { kind: "card"; id: string } | null; maxLength?: number; initial?: string; hostKeys?: string[]; disabled?: boolean }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  return <div>
    <MentionTextarea ref={ref} target={target} noun="card" aria-label="Write a comment" value={value} maxLength={maxLength} disabled={disabled}
      onValueChange={setValue}
      onKeyDown={(event) => {
        hostKeys.push(event.key);
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); setValue(""); }
      }} />
    <EmojiInsertButton textareaRef={ref} value={value} onValueChange={setValue} />
  </div>;
}

function Panel({ sheet = false, onClose, returnFocus }: { sheet?: boolean; onClose: () => void; returnFocus?: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  return <div ref={container}><button ref={anchor} type="button">Anchor</button>
    <EmojiPickerPanel insert sheet={sheet} anchorRef={anchor} containerRef={container} title="Insert emoji" onPick={() => undefined} onClose={onClose} returnFocus={returnFocus} /></div>;
}

/** The app's popstate handler: dialogs first, else a route change (recorded). */
function usePopState(routes: string[]) {
  useEffect(() => {
    const onPop = (event: PopStateEvent) => { if (!popStateClosedDialog(event)) routes.push("route"); };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [routes]);
}
function BackHost({ routes }: { routes: string[] }) {
  usePopState(routes);
  return <CommentHost />;
}
async function back() {
  await act(async () => {
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    window.history.back();
    await Promise.race([popped, Bun.sleep(500)]);
    await Bun.sleep(10);
  });
}

describe("T732 the picker's size, category jumps, Back, and the phone sheet", () => {
  test("a section's placeholder sets only its height (QA Q1: the popover took a skipped section's height as its width)", () => {
    expect(emojiSectionStyle(17, 8, EMOJI_ROW_HEIGHT.popup)).toEqual({ containIntrinsicBlockSize: `auto ${EMOJI_SECTION_HEAD + 3 * 40}px` });
    expect(emojiSectionStyle(14, 7, EMOJI_ROW_HEIGHT.sheet)).toEqual({ containIntrinsicBlockSize: `auto ${EMOJI_SECTION_HEAD + 2 * 52}px` });
    const markup = renderToStaticMarkup(<Panel onClose={() => undefined} />);
    // Rendered on the server the catalog is already loaded here: every section carries a block size only.
    expect(markup).toContain("contain-intrinsic-block-size:auto ");
    expect(markup).not.toContain("contain-intrinsic-size");
  });

  test("the jump arithmetic uses boxes on screen, not offsets (QA Q2), and stays within the scroll range", () => {
    // The body at 100 px from the top, scrolled 0; Flags' section at 5,100: scroll 5,000.
    expect(emojiJumpScrollTop({ scrollTop: 0, top: 100 }, 5100)).toBe(5000);
    // Already scrolled 1,200: the section's box moved up by as much.
    expect(emojiJumpScrollTop({ scrollTop: 1200, top: 100, clientTop: 1 }, 400)).toBe(1499);
    // A section above the view (scrolling back up), and the clamps.
    expect(emojiJumpScrollTop({ scrollTop: 3000, top: 100 }, -900)).toBe(2000);
    expect(emojiJumpScrollTop({ scrollTop: 0, top: 100, scrollHeight: 3000, clientHeight: 400 }, 9000)).toBe(2600);
    expect(emojiJumpScrollTop({ scrollTop: 50, top: 100 }, 0)).toBe(0);
  });

  test("a jump button scrolls the body so that section is at the top, measuring again while it settles", async () => {
    const view = await render(<Panel onClose={() => undefined} />);
    await view.waitFor(() => cell("rocket"));
    const body = document.querySelector<HTMLElement>(".ui-popup-body")!;
    Object.defineProperty(body, "scrollHeight", { configurable: true, value: 20000 });
    Object.defineProperty(body, "clientHeight", { configurable: true, value: 360 });
    body.getBoundingClientRect = () => new DOMRect(0, 120, 330, 360);
    const flags = document.querySelector<HTMLElement>('.emoji-picker-section[aria-labelledby$="-flags"]')!;
    // The section sits 9,000 px down the content; after the first scroll its estimate above changes by 40 px.
    let calls = 0;
    flags.getBoundingClientRect = () => {
      calls += 1;
      const shift = calls > 1 ? 40 : 0;
      return new DOMRect(0, 120 + 9000 + shift - body.scrollTop, 330, 400);
    };
    await view.click(document.querySelector<HTMLButtonElement>('.emoji-picker-jump button[aria-label="Flags"]')!);
    await act(async () => { await Bun.sleep(150); });
    expect(body.scrollTop).toBe(9040);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  test("the popover is a history layer: Back closes only the picker, at desktop width and in the phone sheet", async () => {
    for (const phone of [false, true]) {
      if (phone) (window as unknown as { innerWidth: number }).innerWidth = 390;
      const routes: string[] = [];
      const view = await render(<BackHost routes={routes} />);
      await act(async () => { textarea().focus(); });
      await view.click(insertButton());
      await view.waitFor(() => cell("rocket"));
      expect(Boolean(document.querySelector(".ui-sheet"))).toBe(phone);
      await back();
      await view.waitFor(() => cell("rocket") === null);
      // Back was the picker's: no route change, the comment box is still there.
      expect(routes).toEqual([]);
      expect(textarea()).not.toBeNull();
      await view.rerender(<div />);
    }
  });

  test("the phone sheet's Close and its scrim give focus back to the composer (review R3)", async () => {
    (window as unknown as { innerWidth: number }).innerWidth = 390;
    for (const which of ["Close button", "scrim"]) {
      const view = await render(<CommentHost initial="abc" />);
      await act(async () => { textarea().focus(); textarea().setSelectionRange(1, 1); });
      await view.click(insertButton());
      await view.waitFor(() => cell("rocket"));
      const target = which === "scrim" ? document.querySelector<HTMLElement>(".ui-sheet-scrim")! : document.querySelector<HTMLElement>('.ui-sheet-header button[aria-label="Close"]')!;
      await view.click(target);
      expect(document.querySelector(".ui-sheet")).toBeNull();
      expect(document.activeElement).toBe(textarea());
      expect(textarea().selectionStart).toBe(1);
      await view.rerender(<div />);
    }
  });

  test("a press on the picker's own trigger does not count as outside (the trigger's click toggles it)", async () => {
    const view = await render(<CommentHost />);
    await act(async () => { textarea().focus(); });
    await press(insertButton());
    await view.waitFor(() => cell("rocket"));
    expect(insertButton().getAttribute("aria-expanded")).toBe("true");
    // The second press closes it (toggle) and focus is back in the textarea at once.
    await press(insertButton());
    expect(cell("rocket")).toBeNull();
    expect(document.activeElement).toBe(textarea());
    // A press outside still closes it.
    await press(insertButton());
    await view.waitFor(() => cell("rocket"));
    await act(async () => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
    expect(cell("rocket")).toBeNull();
  });

  test("styles: 44 px category targets in the sheet (QA Q4); host button rules cannot resize the picker, and the card composer is lifted while it is open (QA Q3)", () => {
    const picker = readFileSync(join(repo, "src/ui/emojiPicker.css"), "utf8");
    expect(picker).toMatch(/\.ui-sheet \.emoji-picker-head \.emoji-picker-jump button \{ width: 44px; height: 44px; min-width: 44px;/);
    expect(picker).toContain(".emoji-picker-head .emoji-picker-jump button, .emoji-picker-head .emoji-picker-tones button, .emoji-picker-grid .emoji-picker-cell { min-height: 0; margin: 0; }");
    const suggest = readFileSync(join(repo, "src/ui/emojiSuggest.css"), "utf8");
    expect(suggest).toContain(".task-card-modal .task-comment-composer:has(.emoji-insert .ui-popup) { z-index: 4; }");
    // Avatar stacks sit at z-index 3 inside their own stacking context; a comment's avatar has none (D1705).
    const tasks = readFileSync(join(repo, "src/tasks/tasks.css"), "utf8");
    expect(tasks).toContain(".task-card-people > .task-avatar:nth-child(1) { position: relative; z-index: 3; }");
    expect(tasks).toContain(".task-composer-actions button { min-height: 40px; margin: 0; }");
  });
});

describe("T733 a chunk that fails to load never reloads the page or crashes the app (review R1)", () => {
  type Listener = (event: { payload?: unknown; preventDefault: () => void; defaultPrevented?: boolean }) => void;
  function install() {
    chunkReload.resetChunkReloadForTests();
    const calls: string[] = [];
    let listener: Listener | null = null;
    const store = new Map<string, string>();
    chunkReload.installChunkReload({
      addEventListener: ((_name: string, handler: Listener) => { listener = handler; }) as never,
      sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } },
      location: { href: "https://nook.test/notes", reload: () => { calls.push("reload"); }, replace: (url: string) => { calls.push(`replace ${url}`); } } as never
    });
    chunkReload.onChunkLoadFailure(() => calls.push("update notice told"));
    const fire = (payload: unknown) => {
      let prevented = false;
      listener!({ payload, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    return { calls, fire };
  }

  test("while a soft import is in flight its failure is told to the update notice, but nothing reloads and the import rejects", async () => {
    const { calls, fire } = install();
    let fail: (reason: unknown) => void = () => undefined;
    const loading = chunkReload.softImport("emoji", () => new Promise<never>((_resolve, reject) => { fail = reject; }));
    const error = new TypeError("Failed to fetch dynamically imported module: https://nook.test/assets/emojiRuntime-abc123.js");
    // Vite dispatches the event before the import's promise rejects.
    expect(fire(error)).toBe(false);
    fail(error);
    await expect(loading).rejects.toBe(error);
    expect(calls).toEqual(["update notice told"]);
    // Safari names no file: still the soft one while it is in flight. A CSS preload failure names the file.
    const again = chunkReload.softImport("emoji", () => new Promise<never>(() => undefined));
    void again;
    expect(fire(new TypeError("Importing a module script failed."))).toBe(false);
    expect(fire(new Error("Unable to preload CSS for /assets/EmojiPicker-x1.css"))).toBe(false);
    expect(calls).toEqual(["update notice told", "update notice told", "update notice told"]);
    // Another chunk failing meanwhile still reloads, once, as before.
    expect(fire(new TypeError("Failed to fetch dynamically imported module: https://nook.test/assets/WhiteboardPicker-9.js"))).toBe(true);
    expect(calls.at(-1)).toBe("reload");
  });

  test("with no soft import in flight, a failure reloads as before; a module Vite settled as undefined rejects", async () => {
    const { calls, fire } = install();
    expect(chunkReload.isSoftFailure(new Error("x.js"))).toBe(false);
    expect(fire(new TypeError("Failed to fetch dynamically imported module: https://nook.test/assets/emojiRuntime-abc.js"))).toBe(true);
    expect(calls).toEqual(["update notice told", "reload"]);
    await expect(chunkReload.softImport("emoji", () => Promise.resolve(undefined))).rejects.toThrow("did not load");
  });

  test("the runtime loader keeps no failed load: the next load tries again; typing waits a moment before asking again", async () => {
    let attempts = 0;
    let works = false;
    const real = await import("../src/ui/emojiRuntime");
    setEmojiRuntimeImportForTests(() => { attempts += 1; return works ? Promise.resolve(real) : Promise.reject(new TypeError("Failed to fetch dynamically imported module")); });
    try {
      await expect(loadEmojiRuntime()).rejects.toThrow();
      expect(emojiData.emojiRuntimeIfLoaded()).toBeNull();
      // A ":" typed right after: no new request within EMOJI_RETRY_MS.
      await expect(loadEmojiRuntime({ passive: true })).rejects.toThrow("retry");
      expect(attempts).toBe(1);
      expect(EMOJI_RETRY_MS).toBeGreaterThan(0);
      // A picker opening asks again at once, and this time it loads.
      works = true;
      expect(await loadEmojiRuntime()).toBe(real);
      expect(attempts).toBe(2);
    } finally {
      setEmojiRuntimeImportForTests(null);
      await loadEmojiRuntime();
    }
  });

  test("typing ':ta' while the runtime cannot load shows no list and throws nothing", async () => {
    setEmojiRuntimeImportForTests(() => Promise.reject(new TypeError("offline")));
    try {
      await render(<CommentHost />);
      await act(async () => { textarea().focus(); });
      await type("hi :tad");
      expect(emojiList()).toBeNull();
      expect(textarea().value).toBe("hi :tad");
    } finally {
      setEmojiRuntimeImportForTests(null);
      await loadEmojiRuntime();
    }
  });

  test("the picker's chunk failing closes the picker with a notice and focus back; the next open loads it", async () => {
    const toasts = captureToasts();
    let fail = true;
    const real = await import("../src/ui/EmojiPicker");
    setEmojiPanelImportForTests(() => fail ? Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/EmojiPicker-1.js")) : Promise.resolve(real));
    const view = await render(<CommentHost initial="abc" />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(2, 2); });
    await view.click(insertButton());
    await view.waitFor(() => toasts.length > 0);
    expect(toasts).toEqual([{ kind: "warning", message: EMOJI_LOAD_FAILED }]);
    expect(insertButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(textarea());
    expect(textarea().selectionStart).toBe(2);
    // The app is still there, and the next press tries again.
    fail = false;
    await view.click(insertButton());
    await view.waitFor(() => cell("rocket"));
  });

  test("the catalog failing while the picker is open closes it with the notice", async () => {
    const toasts = captureToasts();
    setEmojiRuntimeImportForTests(() => Promise.reject(new TypeError("offline")));
    let closes = 0;
    let returns = 0;
    try {
      const view = await render(<Panel onClose={() => { closes += 1; }} returnFocus={() => { returns += 1; }} />);
      await view.waitFor(() => closes > 0);
      expect(toasts).toEqual([{ kind: "warning", message: EMOJI_LOAD_FAILED }]);
      expect(returns).toBe(1);
    } finally {
      setEmojiRuntimeImportForTests(null);
      await loadEmojiRuntime();
    }
  });

  test("LazyEmojiPickerPanel renders the panel once loaded", async () => {
    const view = await render(<LazyHost />);
    await view.waitFor(() => cell("rocket"));
  });
});

function LazyHost() {
  const anchor = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  return <div ref={container}><button ref={anchor} type="button">Anchor</button>
    <LazyEmojiPickerPanel insert sheet={false} anchorRef={anchor} containerRef={container} title="Insert emoji" onPick={() => undefined} onClose={() => undefined} /></div>;
}

describe("T734 the textarea's list and button", () => {
  test("the host clearing the box (⌘Enter sent it) closes the list; Enter then belongs to the host (review R2)", async () => {
    const hostKeys: string[] = [];
    const view = await render(<CommentHost hostKeys={hostKeys} />);
    await act(async () => { textarea().focus(); });
    await type("hi :ta");
    await view.waitFor(() => emojiList());
    await key("Enter", { metaKey: true });
    expect(textarea().value).toBe("");
    expect(emojiList()).toBeNull();
    await key("Enter");
    expect(textarea().value).toBe("");
    expect(hostKeys).toEqual(["Enter", "Enter"]);
  });

  test("disabling the field while the list is open closes it", async () => {
    const view = await render(<CommentHost />);
    await act(async () => { textarea().focus(); });
    await type(":ta");
    await view.waitFor(() => emojiList());
    await view.rerender(<CommentHost disabled />);
    expect(emojiList()).toBeNull();
  });

  test("with an @mention query open, one Escape closes the emoji list and the mention's (review R5)", async () => {
    const hostKeys: string[] = [];
    const view = await render(<CommentHost target={{ kind: "card", id: CARD }} hostKeys={hostKeys} />);
    await act(async () => { textarea().focus(); });
    await type("hi @An");
    await view.waitFor(() => mentionList()?.textContent?.includes("Ana Silva"));
    await type(" :ro");
    await view.waitFor(() => emojiList());
    await key("Escape");
    expect(emojiList()).toBeNull();
    await act(async () => { await Bun.sleep(200); });
    expect(mentionList()).toBeNull();
    expect(hostKeys).toEqual([]);
  });

  test("a :name: conversion inside an @mention query starts no mention search with the emoji (review R5)", async () => {
    const view = await render(<CommentHost target={{ kind: "card", id: CARD }} />);
    await act(async () => { textarea().focus(); });
    await type("hi @An");
    await view.waitFor(() => mentionList()?.textContent?.includes("Ana Silva"));
    await type(" :rocket:");
    expect(textarea().value).toBe("hi @An 🚀");
    await act(async () => { await Bun.sleep(250); });
    expect(mentionList()).toBeNull();
    expect(mentionQueries.some((query) => query.includes("🚀"))).toBe(false);
  });

  test("a pick, a conversion, or the button never takes the text past maxLength (review R7)", async () => {
    const toasts = captureToasts();
    expect(fitsMaxLength("abcd", "abc", 4)).toBe(true);
    expect(fitsMaxLength("abcde", "abc", 4)).toBe(false);
    expect(fitsMaxLength("abcde", "abc", -1)).toBe(true);
    expect(fitsMaxLength("abcde", "abc", undefined)).toBe(true);
    // Shrinking text that is already too long is fine.
    expect(fitsMaxLength("abcdef", "abcdefg", 4)).toBe(true);

    // ":england:" (9) would become a 14-unit flag: refused, the typed text stays.
    const flag = catalog.byShortcode.get("england")!.glyph;
    expect(flag.length).toBeGreaterThan(":england:".length);
    const view = await render(<CommentHost maxLength={12} />);
    await act(async () => { textarea().focus(); });
    await type("a :england:");
    expect(textarea().value).toBe("a :england:");
    await view.rerender(<div />);
    const small = await render(<CommentHost maxLength={4} initial="abc" />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(3, 3); });
    // The button: abc + a 2-unit emoji = 5 > 4: refused with a notice, focus back.
    await small.click(insertButton());
    await small.waitFor(() => cell("rocket"));
    await small.click(cell("rocket")!);
    expect(textarea().value).toBe("abc");
    expect(document.activeElement).toBe(textarea());
    expect(toasts).toEqual([{ kind: "warning", message: EMOJI_NO_ROOM }]);
  });

  test("the list's pick past maxLength is refused whole", async () => {
    const toasts = captureToasts();
    // In a skin tone, ":+1" (3 units) becomes "👍🏼" (4): "xx :+1" (6) would grow to 7, past a limit of 6.
    window.localStorage.setItem("mynotes.emoji.skinTone", "2");
    const view = await render(<CommentHost maxLength={6} initial="xx " />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(3, 3); });
    await type(":+1");
    await view.waitFor(() => emojiList());
    await key("Enter");
    expect(textarea().value).toBe("xx :+1");
    expect(emojiList()).toBeNull();
    expect(document.activeElement).toBe(textarea());
    expect(toasts).toEqual([{ kind: "warning", message: EMOJI_NO_ROOM }]);
    // With room, the same pick goes in.
    await view.rerender(<CommentHost maxLength={7} initial="xx " />);
    await type(" :+1");
    await view.waitFor(() => emojiList());
    await view.rerender(<CommentHost maxLength={20} initial="xx " />);
    await key("Enter");
    expect(textarea().value).toBe("xx :+1 👍🏼");
  });

  test("focus and caret are back in the textarea as soon as a pick or Escape returns, before the next key (QA Q6)", async () => {
    const view = await render(<CommentHost initial="abcdef" />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(3, 3); });
    await view.click(insertButton());
    await view.waitFor(() => cell("rocket"));
    // A click, then nothing more: no frame, no timer.
    await act(async () => { cell("rocket")!.click(); });
    expect(document.activeElement).toBe(textarea());
    expect(textarea().value).toBe("abc🚀def");
    expect(textarea().selectionStart).toBe(5);
    // Escape from the search box.
    await view.click(insertButton());
    const search = await view.waitFor(() => document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]'));
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.activeElement).toBe(textarea());
    expect(textarea().selectionStart).toBe(5);
  });

  test("the list above the caret is held by its bottom edge, so it never covers the typed line (QA Q7); aria-expanded while open", async () => {
    const caret = { left: 200, top: 760, height: 20 };
    const placed = caretPopoverPlace(caret, { width: 1280, height: 800 }, 300);
    expect(placed).toEqual({ left: 188, width: 280, bottom: 800 - 760 + 6, above: true });
    // Its bottom edge is 6 px above the caret line, whatever height the list ends up with.
    expect(800 - (placed as { bottom: number }).bottom).toBe(caret.top - 6);
    // With the keyboard up the layout viewport is taller than the visible one: bottom is measured from it.
    expect(caretPopoverPlace(caret, { width: 390, height: 800 }, 300, 900)).toMatchObject({ bottom: 900 - 760 + 6, above: true });
    const below = caretPopoverPlace({ left: 20, top: 100, height: 20 }, { width: 1280, height: 800 }, 300);
    expect(below).toEqual({ left: 12, width: 280, top: 126, above: false });
    expect(caretPopoverStyle(below)).toEqual({ left: 12, top: 126, width: 280 });
    expect(caretPopoverStyle(placed)).toEqual({ left: 188, bottom: 46, width: 280 });
    expect(caretPopoverStyle(null)).toEqual({ visibility: "hidden" });
    // The @mention list keeps its own placement.
    expect(popoverPlace(caret, { width: 1280, height: 800 }, 300)).toEqual({ left: 188, top: 454, width: 280 });

    const view = await render(<CommentHost />);
    await act(async () => { textarea().focus(); });
    expect(textarea().hasAttribute("aria-expanded")).toBe(false);
    await type(":ta");
    await view.waitFor(() => emojiList());
    expect(textarea().getAttribute("aria-expanded")).toBe("true");
    await key("Escape");
    expect(textarea().hasAttribute("aria-expanded")).toBe(false);
  });

  test("among equal ranks, recently used emoji come first; otherwise the order is unchanged (QA Q7)", async () => {
    const plain = rankShortcodes("ta", catalog);
    const last = plain.at(-1)!.emoji;
    const reordered = rankShortcodes("ta", catalog, 8, [last.glyph]);
    // The recent one moves ahead of its equals only (never ahead of a better rank).
    const rankOf = (code: string) => code === "ta" ? 0 : code.startsWith("ta") ? 1 : 2;
    const index = reordered.findIndex((match) => match.emoji === last);
    expect(index).toBeLessThan(plain.length - 1);
    for (const match of reordered.slice(0, index)) expect(rankOf(match.shortcode)).toBeLessThan(rankOf(reordered[index]!.shortcode));
    expect(rankShortcodes("ta", catalog, 8, [])).toEqual(plain);
    // The list reads them from recently used.
    window.localStorage.setItem(EMOJI_RECENT_KEY, JSON.stringify([last.glyph]));
    const view = await render(<CommentHost />);
    await act(async () => { textarea().focus(); });
    await type(":ta");
    const list = await view.waitFor(() => emojiList());
    expect([...list.querySelectorAll("[role=option]")].map((option) => option.getAttribute("aria-label"))).toEqual(reordered.map((match) => `${match.emoji.name}, :${match.shortcode}:`));
  });

  test("a fence closes only with its own marker (review R9)", () => {
    expect(insideTextareaCode("```\ncode\n~~~\n:ta", 17)).toBe(true);
    expect(insideTextareaCode("~~~\ncode\n```\n:ta", 17)).toBe(true);
    expect(insideTextareaCode("```\ncode\n```\n:ta", 17)).toBe(false);
    expect(insideTextareaCode("~~~~\ncode\n~~~\n:ta", 18)).toBe(true);
    expect(insideTextareaCode("~~~~\ncode\n~~~~~\n:ta", 20)).toBe(false);
    // A line opening with ``` plus an info string never closes a fence.
    expect(insideTextareaCode("```\ncode\n```js\n:ta", 19)).toBe(true);
  });
});

/** A plain textarea wired with `bind` only (the reuse path for a new composer). */
function BoundTextarea({ onSend }: { onSend: (text: string) => void }) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const emoji = useEmojiTextarea({ ref, value, onValueChange: setValue });
  return <>
    <textarea aria-label="Message" {...emoji.bind({ onKeyDown: (event) => { if (event.key === "Enter") { event.preventDefault(); onSend(value); setValue(""); } } })} />
    {emoji.list}
  </>;
}

describe("T736 the pieces a new composer reuses", () => {
  test("a plain textarea with emoji.bind gets the list, the pick, the conversion, and its own keys otherwise", async () => {
    const sent: string[] = [];
    const view = await render(<BoundTextarea onSend={(text) => sent.push(text)} />);
    await act(async () => { textarea().focus(); });
    await type("go :roc");
    await view.waitFor(() => emojiList());
    expect(textarea().getAttribute("aria-controls")).toBe(emojiList()!.id);
    await key("Enter");
    const first = rankShortcodes("roc", catalog)[0]!.emoji.glyph;
    expect(textarea().value).toBe(`go ${first}`);
    expect(sent).toEqual([]);
    await type(" :tada:");
    expect(textarea().value).toBe(`go ${first} 🎉`);
    await key("Enter");
    expect(sent).toEqual([`go ${first} 🎉`]);
    expect(textarea().value).toBe("");
  });

  test("the caret helpers live in one module; the emoji hook and the mention textarea no longer import each other", () => {
    const hook = readFileSync(join(repo, "src/ui/emojiTextarea.tsx"), "utf8");
    const mention = readFileSync(join(repo, "src/ui/mentions/MentionTextarea.tsx"), "utf8");
    expect(hook).not.toContain('from "./mentions/MentionTextarea"');
    expect(readFileSync(join(repo, "src/ui/EmojiTextareaList.tsx"), "utf8")).toContain('from "./caretPopover"');
    expect(mention).toContain('export { caretRect, popoverPlace } from "../caretPopover";');
  });

  // The Docker verify image has no docs/ folder; the plan check runs where the docs are.
  const emojiPlan = join(repo, "docs/plan/EMOJI.md");
  test.skipIf(!existsSync(emojiPlan))("the emoji plan documents how a new composer reuses emoji", () => {
    expect(readFileSync(emojiPlan, "utf8")).toContain("## Reusing emoji in a new composer");
  });
});

const { placePopover, POPUP_MAX_HEIGHT, POPUP_GAP } = await import("../src/ui/popoverPosition");

describe("T736b the second browser QA: the desktop picker's width and side", () => {
  test("placement: a list stays below with 160 px of room; the picker (minRoom = the popup's full height) flips above", () => {
    const viewport = { width: 1280, height: 800 };
    // The agent editor's trigger at 1280 × 800: 193 px below it, 539 above.
    const trigger = { top: 551, left: 288, width: 44, height: 44 };
    const list = placePopover(trigger, { width: 343, height: 9000 }, viewport);
    expect(list).toMatchObject({ side: "below", maxHeight: 193 });
    const picker = placePopover(trigger, { width: 343, height: 9000 }, viewport, POPUP_MAX_HEIGHT);
    expect(picker).toMatchObject({ side: "above", maxHeight: POPUP_MAX_HEIGHT, top: 551 - POPUP_GAP - POPUP_MAX_HEIGHT });
    // Room for all of it below: it stays below; little room either way: the roomier side.
    expect(placePopover({ ...trigger, top: 100 }, { width: 343, height: 9000 }, viewport, POPUP_MAX_HEIGHT).side).toBe("below");
    // 154 px below, 228 above: neither holds it, above has more.
    expect(placePopover({ ...trigger, top: 240 }, { width: 343, height: 9000 }, { width: 1280, height: 450 }, POPUP_MAX_HEIGHT)).toMatchObject({ side: "above", maxHeight: 228 });
  });

  test("the picker's popover asks for its full height: near the bottom it opens above its trigger", async () => {
    const height = window.innerHeight;
    const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const rect = HTMLButtonElement.prototype.getBoundingClientRect;
    (window as unknown as { innerHeight: number }).innerHeight = 800;
    // The anchor 193 px above the viewport's bottom gutter; the popup's content taller than any room.
    HTMLButtonElement.prototype.getBoundingClientRect = function (this: HTMLButtonElement) {
      return this.textContent === "Anchor" ? new DOMRect(288, 551, 44, 44) : rect.call(this);
    };
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("ui-popup") ? 9000 : 0; } });
    try {
      const view = await render(<Panel onClose={() => undefined} />);
      const popup = await view.waitFor(() => document.querySelector<HTMLElement>(".ui-popup[data-side]"));
      expect(popup.dataset.side).toBe("above");
      expect(popup.style.maxHeight).toBe(`${POPUP_MAX_HEIGHT}px`);
      await view.rerender(<div />);
    } finally {
      HTMLButtonElement.prototype.getBoundingClientRect = rect;
      if (scrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeight);
      else delete (HTMLElement.prototype as { scrollHeight?: number }).scrollHeight;
      (window as unknown as { innerHeight: number }).innerHeight = height;
    }
  });

  test("styles: the popover's size does not wait for the emoji: the grid's width with the scrollbar's room kept, and the popup's full height", () => {
    const picker = readFileSync(join(repo, "src/ui/emojiPicker.css"), "utf8");
    expect(picker).toContain(`.ui-popup:has(> .ui-popup-body > .emoji-picker-body) { height: ${POPUP_MAX_HEIGHT}px; }`);
    expect(picker).toContain(".ui-popup .emoji-picker-body { width: calc(8 * 38px + 7 * 2px); }");
    expect(picker).toContain(".ui-popup .ui-popup-body:has(> .emoji-picker-body) { scrollbar-gutter: stable; }");
    // The same 8 columns of 38 px with 2 px gaps as the grid itself; the sheet keeps its flexible columns.
    expect(picker).toContain(".emoji-picker-grid { display: grid; grid-template-columns: repeat(8, 38px); gap: 2px; }");
    expect(picker).toContain(".ui-sheet .emoji-picker-grid { grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }");
  });
});
