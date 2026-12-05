/**
 * Emoji in textareas and the picker, rendered with happy-dom (docs/plan/EMOJI.md D1406–D1414):
 * the `:shortcode` list in MentionTextarea (T722), the typed `:name:` conversion (T723), the @mention
 * picker beside it (T724), the list's accessibility (T725), the picker's skin tone (T726) and insert
 * mode (T727), and the comment box's emoji button (T729).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { useRef, useState } from "react";
import { installDom, render } from "./support/dom";

installDom("http://nook.test/tasks");

const { act } = await import("react");
const { loadEmojiCatalog } = await import("../src/ui/emojiData");
const { EMOJI_RECENT_KEY, EMOJI_SKIN_TONE_KEY, rankShortcodes } = await import("../src/ui/emojiModel");
const { MentionTextarea } = await import("../src/ui/mentions/MentionTextarea");
const { EmojiPickerPanel } = await import("../src/ui/EmojiPicker");
const { EmojiInsertButton } = await import("../src/ui/EmojiInsertButton");
const catalog = await loadEmojiCatalog();

const CARD = "0b8f7c2e-4444-4444-8444-000000000077";
const ana = { id: "0b7c1a52-3f5e-4d8e-9a51-0c6a7f2b9d11", displayName: "Ana Silva", avatarUrl: null, canRead: true };

// People for the @mention picker: any /people/mentionable query answers Ana (after the DOM's own fetch is installed).
let mentionCalls = 0;
let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/people/mentionable")) { mentionCalls += 1; return new Response(JSON.stringify({ people: [ana] }), { status: 200, headers: { "Content-Type": "application/json" } }); }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
});
// Restored after each test, before the DOM itself goes away (a later file must get the real fetch back).
afterEach(() => { globalThis.fetch = realFetch; });

afterEach(() => { window.localStorage.clear(); });

const textarea = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
const emojiList = () => document.querySelector<HTMLElement>(".emoji-suggest");
const mentionList = () => document.querySelector<HTMLElement>(".mention-list");
const setValue = (element: HTMLTextAreaElement, value: string) => Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);

/** Types `text` at the caret one character at a time, as a keyboard does (or in one piece as `inputType`, e.g. a paste). */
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
async function key(name: string) {
  await act(async () => { textarea().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
}

/** A controlled MentionTextarea, as the comment boxes use it; host keys and values are recorded. */
function Host({ target = null, hostKeys, values }: { target?: { kind: "card"; id: string } | null; hostKeys: string[]; values: string[] }) {
  const [value, setValue] = useState("");
  return <div onKeyDown={(event) => hostKeys.push(`parent:${event.key}`)}>
    <MentionTextarea target={target} noun="card" aria-label="Write a comment" value={value}
      onValueChange={(next) => { values.push(next); setValue(next); }}
      onKeyDown={(event) => hostKeys.push(event.key)} />
  </div>;
}

describe("T722 the list in a textarea", () => {
  test("opens on ':ta', arrows move, Enter picks: the value and caret are right", async () => {
    const hostKeys: string[] = [];
    const values: string[] = [];
    const view = await render(<Host hostKeys={hostKeys} values={values} />);
    await act(async () => { textarea().focus(); });
    await type("Ship it :t");
    expect(emojiList()).toBeNull();
    await type("a");
    await view.waitFor(() => emojiList());
    const expected = rankShortcodes("ta", catalog);
    const options = [...emojiList()!.querySelectorAll("[role=option]")];
    expect(options).toHaveLength(expected.length);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    await key("ArrowDown");
    await key("ArrowDown");
    await key("ArrowUp");
    expect(emojiList()!.querySelectorAll("[role=option]")[1]!.getAttribute("aria-selected")).toBe("true");
    await key("Enter");
    const glyph = expected[1]!.emoji.glyph;
    expect(textarea().value).toBe(`Ship it ${glyph}`);
    expect(textarea().selectionStart).toBe(`Ship it ${glyph}`.length);
    expect(emojiList()).toBeNull();
    // The list used the keys; the host saw none of them.
    expect(hostKeys).toEqual([]);
    // A pick lands in recently used.
    expect(JSON.parse(window.localStorage.getItem(EMOJI_RECENT_KEY) ?? "[]")).toEqual([glyph]);
  });

  test("Escape closes only the list, the host never sees it, and that ':' stays closed", async () => {
    const hostKeys: string[] = [];
    await render(<Host hostKeys={hostKeys} values={[]} />);
    await act(async () => { textarea().focus(); });
    await type(":roc");
    expect(emojiList()).not.toBeNull();
    await key("Escape");
    expect(emojiList()).toBeNull();
    expect(hostKeys).toEqual([]);
    await type("k");
    expect(emojiList()).toBeNull();
    // Escape with no list open belongs to the host (a dialog closes).
    await key("Escape");
    expect(hostKeys).toEqual(["Escape", "parent:Escape"]);
    // A new ":" opens again.
    await type(" :roc");
    expect(emojiList()).not.toBeNull();
  });

  test("no list in code, or for 10:30", async () => {
    await render(<Host hostKeys={[]} values={[]} />);
    await act(async () => { textarea().focus(); });
    await type("see `:tad");
    expect(emojiList()).toBeNull();
    await type("` and 10:30 and :tad");
    expect(emojiList()).not.toBeNull();
  });
});

describe("T723 conversion", () => {
  test("typing the closing colon of :tada: converts; a paste does not", async () => {
    const values: string[] = [];
    await render(<Host hostKeys={[]} values={values} />);
    await act(async () => { textarea().focus(); });
    await type("Done :tada:");
    expect(textarea().value).toBe("Done 🎉");
    expect(textarea().selectionStart).toBe("Done 🎉".length);
    expect(values.at(-1)).toBe("Done 🎉");
    await type(" and :nope:");
    expect(textarea().value).toBe("Done 🎉 and :nope:");
    await type(" :tada:", "insertFromPaste");
    expect(textarea().value).toBe("Done 🎉 and :nope: :tada:");
  });

  test("the conversion uses the chosen skin tone", async () => {
    window.localStorage.setItem(EMOJI_SKIN_TONE_KEY, "2");
    await render(<Host hostKeys={[]} values={[]} />);
    await act(async () => { textarea().focus(); });
    await type(":+1:");
    expect(textarea().value).toBe("👍🏼");
  });
});

describe("T724 beside the @mention picker", () => {
  test("the mention picker still works; with both possible the nearer trigger wins", async () => {
    const values: string[] = [];
    const view = await render(<Host target={{ kind: "card", id: CARD }} hostKeys={[]} values={values} />);
    await act(async () => { textarea().focus(); });
    await type("hi @An");
    await view.waitFor(() => mentionList()?.textContent?.includes("Ana Silva"));
    expect(emojiList()).toBeNull();
    // ":ro" after the "@An": the emoji trigger is nearer the caret, so its list shows instead.
    await type(" :ro");
    await view.waitFor(() => emojiList());
    expect(mentionList()).toBeNull();
    expect(textarea().getAttribute("aria-controls")).toBe(emojiList()!.id);
    // Back to only the mention: Backspace the emoji query.
    await act(async () => {
      const element = textarea();
      setValue(element, "hi @Ana");
      element.setSelectionRange(7, 7);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
    });
    await view.waitFor(() => mentionList()?.textContent?.includes("Ana Silva"));
    await key("Enter");
    expect(textarea().value).toBe(`hi @[Ana Silva](user:${ana.id}) `);
    expect(mentionCalls).toBeGreaterThan(0);
  });
});

describe("T725 the list's accessibility", () => {
  test("a listbox of named options; the textarea points at the active one", async () => {
    const view = await render(<Host hostKeys={[]} values={[]} />);
    await act(async () => { textarea().focus(); });
    // ":ta" lists several rows, so the arrow has somewhere to go (review R12: ":tada" had one).
    await type(":ta");
    const list = await view.waitFor(() => emojiList());
    const expected = rankShortcodes("ta", catalog);
    expect(expected.length).toBeGreaterThanOrEqual(2);
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.getAttribute("aria-label")).toBe("Emoji");
    const options = list.querySelectorAll("[role=option]");
    expect(options).toHaveLength(expected.length);
    const first = options[0]!;
    expect(first.getAttribute("aria-label")).toBe(`${expected[0]!.emoji.name}, :${expected[0]!.shortcode}:`);
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(first.querySelector(".emoji-suggest-glyph")!.getAttribute("aria-hidden")).toBe("true");
    expect(textarea().getAttribute("aria-autocomplete")).toBe("list");
    expect(textarea().getAttribute("aria-controls")).toBe(list.id);
    expect(textarea().getAttribute("aria-activedescendant")).toBe(first.id);
    await key("ArrowDown");
    const second = list.querySelectorAll("[role=option]")[1]!;
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(first.getAttribute("aria-selected")).toBe("false");
    expect(textarea().getAttribute("aria-activedescendant")).toBe(second.id);
    // The names read "name, :shortcode:" (party popper is :tada:).
    await key("Escape");
    await type("da");
    expect(emojiList()).toBeNull();
    await type(" :tada");
    const tada = await view.waitFor(() => emojiList());
    expect(tada.querySelector("[role=option]")!.getAttribute("aria-label")).toBe("party popper, :tada:");
  });
});

function Panel({ insert = false, onPick, onClose, returnFocus }: { insert?: boolean; onPick: (glyph: string) => void; onClose: () => void; returnFocus?: () => void }) {
  const anchor = useRef<HTMLButtonElement>(null);
  const container = useRef<HTMLDivElement>(null);
  return <div ref={container}><button ref={anchor} type="button">Anchor</button>
    <EmojiPickerPanel insert={insert} value={insert ? undefined : "🤖"} sheet={false} anchorRef={anchor} containerRef={container} title="Insert emoji"
      onPick={onPick} onClose={onClose} returnFocus={returnFocus} /></div>;
}
const cell = (name: string) => document.querySelector<HTMLButtonElement>(`.emoji-picker-cell[aria-label="${name}"]`);

describe("T726 the picker's skin tone", () => {
  test("choosing a tone redraws toned cells, leaves others, and persists", async () => {
    const view = await render(<Panel onPick={() => undefined} onClose={() => undefined} />);
    await view.waitFor(() => cell("waving hand"));
    expect(cell("waving hand")!.textContent).toBe("👋");
    const radio = document.querySelector<HTMLButtonElement>('[role=radio][aria-label="Medium skin tone"]')!;
    await view.click(radio);
    expect(radio.getAttribute("aria-checked")).toBe("true");
    expect(cell("waving hand")!.textContent).toBe("👋🏽");
    expect(cell("rocket")!.textContent).toBe("🚀");
    expect(window.localStorage.getItem(EMOJI_SKIN_TONE_KEY)).toBe("3");
    // A Flags section is there too.
    expect(document.querySelector('.emoji-picker-section h5')).not.toBeNull();
    expect([...document.querySelectorAll(".emoji-picker-section h5")].map((heading) => heading.textContent)).toContain("Flags");
  });

  test("a new picker opens in the saved tone", async () => {
    window.localStorage.setItem(EMOJI_SKIN_TONE_KEY, "5");
    const view = await render(<Panel onPick={() => undefined} onClose={() => undefined} />);
    await view.waitFor(() => cell("waving hand"));
    expect(document.querySelector('[role=radio][aria-checked="true"]')!.getAttribute("aria-label")).toBe("Dark skin tone");
    expect(cell("waving hand")!.textContent).toBe("👋🏿");
  });
});

describe("T727 insert mode", () => {
  test("no Remove footer; a pick calls back once and closes, leaving focus to the host", async () => {
    const picks: string[] = [];
    let closes = 0;
    let returns = 0;
    const view = await render(<Panel insert onPick={(glyph) => picks.push(glyph)} onClose={() => { closes += 1; }} returnFocus={() => { returns += 1; }} />);
    await view.waitFor(() => cell("rocket"));
    expect(view.button("Remove emoji")).toBeNull();
    expect(document.querySelector(".emoji-picker-cell[aria-pressed]")).toBeNull();
    await view.click(cell("rocket")!);
    expect(picks).toEqual(["🚀"]);
    expect(closes).toBe(1);
    expect(returns).toBe(0);
  });

  test("Escape closes without a pick and hands focus back to the composer", async () => {
    let closes = 0;
    let returns = 0;
    const view = await render(<Panel insert onPick={() => { throw new Error("no pick"); }} onClose={() => { closes += 1; }} returnFocus={() => { returns += 1; }} />);
    const search = await view.waitFor(() => document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]'));
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(closes).toBe(1);
    expect(returns).toBe(1);
  });
});

function ButtonHost() {
  const [value, setValue] = useState("abcdef");
  const ref = useRef<HTMLTextAreaElement>(null);
  return <div>
    <textarea ref={ref} aria-label="Comment" value={value} onChange={(event) => setValue(event.target.value)} />
    <EmojiInsertButton textareaRef={ref} value={value} onValueChange={setValue} />
  </div>;
}

describe("T729 the comment box's emoji button", () => {
  test("inserts at the textarea's caret and gives the textarea its focus and caret back", async () => {
    const view = await render(<ButtonHost />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(3, 3); });
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Insert emoji"]')!;
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    await view.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await view.waitFor(() => cell("rocket"));
    await view.click(cell("rocket")!);
    await view.waitFor(() => document.activeElement === textarea());
    expect(textarea().value).toBe("abc🚀def");
    expect(textarea().selectionStart).toBe(5);
    expect(textarea().selectionEnd).toBe(5);
    expect(cell("rocket")).toBeNull();
  });

  test("a selection is replaced; closing without a pick restores the caret", async () => {
    const view = await render(<ButtonHost />);
    await act(async () => { textarea().focus(); textarea().setSelectionRange(1, 4); });
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Insert emoji"]')!;
    await view.click(button);
    const search = await view.waitFor(() => document.querySelector<HTMLInputElement>('input[aria-label="Search emoji"]'));
    await act(async () => { search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    await view.waitFor(() => document.activeElement === textarea());
    expect([textarea().selectionStart, textarea().selectionEnd]).toEqual([1, 4]);
    await view.click(button);
    await view.waitFor(() => cell("rocket"));
    await view.click(cell("rocket")!);
    await view.waitFor(() => textarea().value === "a🚀ef");
    expect(textarea().selectionStart).toBe(3);
  });
});
