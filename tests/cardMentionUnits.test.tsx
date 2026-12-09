import { afterEach, describe, expect, test } from "bun:test";
import { useState } from "react";
import { installDom, mockApi, render } from "./support/dom";
import { MENTIONABLE_LIMIT_DEFAULT, mentionMarkdown, type MentionCandidate } from "../shared/itemActivity";
import { settleEdit, showStored, storeShown, unitAtCaret } from "../src/ui/mentions/mentionUnits";
import { textEdit, type MentionToken } from "../src/ui/mentions/mentionTokensModel";

/**
 * D1736 (card comment boxes, after D1733): a mention is one unit. Opening stored text never loses a
 * mention (one that would not come back exactly stays in its stored form), and an edit that breaks a
 * mention removes the whole "@Name", keeping what was typed. A pick goes through the browser's own
 * editing where it exists, so Ctrl/⌘+Z takes it back.
 */
installDom("http://nook.test/tasks");
const { act } = await import("react");
const { MentionTextarea } = await import("../src/ui/mentions/MentionTextarea");

const ada = "9596990f-f752-46a2-a66a-e41305b37ea8";
const lena = "10c07d1b-3296-4e2e-a650-7b4d2d1c7bfe";
const at = (name: string, id = ada) => mentionMarkdown(name, id);

describe("showStored: an unedited comment saves exactly as stored", () => {
  const cases: [string, string, string][] = [
    ["clean", `Thanks ${at("Ada")}, see ${at("Lena Fisch", lena)}.`, "Thanks @Ada, see @Lena Fisch."],
    ["glued word after", `${at("Ada")}s typo`, `${at("Ada")}s typo`],
    ["glued word before", `x${at("Ada")} typo`, `x${at("Ada")} typo`],
    ["after a colon", `cc:${at("Ada")}`, `cc:${at("Ada")}`],
    ["in quotes", `"${at("Ada")}"`, `"${at("Ada")}"`],
    ["one clean, one glued", `${at("Lena Fisch", lena)} and ${at("Ada")}s`, `@Lena Fisch and ${at("Ada")}s`],
    ["two glued together", `${at("Ada")}${at("Lena Fisch", lena)}`, `@Ada${at("Lena Fisch", lena)}`],
    ["upper-case id", `${at("Ada", ada.toUpperCase())} hi`, `${at("Ada", ada.toUpperCase())} hi`]
  ];
  for (const [name, stored, text] of cases) test(name, () => {
    const shown = showStored(stored);
    expect(shown.text).toBe(text);
    expect(storeShown(shown.text, shown.tokens)).toBe(stored);
  });
});

describe("settleEdit: an edit that breaks a mention removes it whole", () => {
  const open = (stored: string) => showStored(stored);
  const edit = (stored: string, change: (text: string) => [string, number]) => {
    const shown = open(stored);
    const [after, caret] = change(shown.text);
    const next = settleEdit(shown.text, shown.tokens, after, caret);
    return { ...next, stored: storeShown(next.text, next.tokens) };
  };
  test("Backspace right BEFORE a mention (MSG-F review H2): the card rule still takes it; a box passing its own rule (Messages) keeps it", () => {
    const shown = open(`hi ${at("Ada")} there`);
    // The caret at the mention's left edge: Backspace removed the space, gluing "hi" to it.
    const card = settleEdit(shown.text, shown.tokens, "hi@Ada there", 2);
    expect(card).toMatchObject({ text: "hi there", caret: 2 });
    const exact = (text: string, tokens: readonly MentionToken[]) => new Map(tokens.filter((token) => text.startsWith(token.text, token.at)).map((token) => [token.at, token]));
    const kept = settleEdit(shown.text, shown.tokens, "hi@Ada there", 2, false, exact);
    expect(kept).toMatchObject({ text: "hi@Ada there", caret: null });
    expect(kept.tokens).toEqual([{ ...shown.tokens[0]!, at: 2 }]);
  });
  test("Backspace right after a mention", () => {
    const next = edit(`hi ${at("Ada")} there`, (text) => [text.replace("@Ada", "@Ad"), 6]);
    expect(next).toMatchObject({ text: "hi  there", caret: 3, stored: "hi  there" });
  });
  test("Delete right before a mention (at position 0)", () => {
    const next = edit(`${at("Ada")} there`, (text) => [text.slice(1), 0]);
    expect(next).toMatchObject({ text: " there", caret: 0, stored: " there" });
  });
  test("a mention at the end", () => {
    const next = edit(`see ${at("Lena Fisch", lena)}`, (text) => [text.slice(0, -1), text.length - 1]);
    expect(next).toMatchObject({ text: "see ", caret: 4 });
  });
  test("a cut across half of it", () => {
    // "go @Lena Fisch now": cut "Fisch now".
    const next = edit(`go ${at("Lena Fisch", lena)} now`, (text) => [text.slice(0, 9), 9]);
    expect(next).toMatchObject({ text: "go ", caret: 3, stored: "go " });
  });
  test("typing inside the name keeps the typed text", () => {
    const next = edit(`a ${at("Ada")} b`, (text) => ["a @Axda b", 5]);
    expect(next).toMatchObject({ text: "a x b", caret: 3, stored: "a x b" });
  });
  test("an IME-style replace of part of the name", () => {
    // The composition turned the "s" into "ś" (caret after it): the name goes, "ś" stays.
    const next = edit(`a ${at("Lena Fisch", lena)} b`, (text) => [text.replace("Fisch", "Fiśch"), 11]);
    expect(next).toMatchObject({ text: "a ś b", caret: 3, stored: "a ś b" });
  });
  test('"@Lena Fisch" then "er" glued on: the mention goes, "er" stays (never "@Lena Fischer" looking linked)', () => {
    const shown = open(`${at("Lena Fisch", lena)} `);
    // Backspace takes the space (the mention still stands), then "e" glued on breaks it.
    const one = settleEdit(shown.text, shown.tokens, "@Lena Fisch", 11);
    expect(storeShown(one.text, one.tokens)).toBe(at("Lena Fisch", lena));
    const two = settleEdit(one.text, one.tokens, "@Lena Fische", 12);
    expect(two).toMatchObject({ text: "e", caret: 1 });
    const three = settleEdit(two.text, two.tokens, "er", 2);
    expect(storeShown(three.text, three.tokens)).toBe("er");
  });
  test("two adjacent mentions: breaking one keeps the other with its id", () => {
    const stored = `${at("Ada")} ${at("Lena Fisch", lena)} ok`;
    const next = edit(stored, (text) => [text.replace("@Ada ", "@Ad "), 3]);
    expect(next.text).toBe(" @Lena Fisch ok");
    expect(next.stored).toBe(` ${at("Lena Fisch", lena)} ok`);
    const second = edit(stored, (text) => [text.replace("@Lena Fisch", "@Lena Fsch"), 7]);
    expect(second.stored).toBe(`${at("Ada")}  ok`);
  });
  test("an edit that does not touch a mention keeps it; an undo keeps the text it brings back", () => {
    const shown = open(`hi ${at("Ada")} there`);
    expect(settleEdit(shown.text, shown.tokens, "hi @Ada there!", 14).caret).toBeNull();
    const undo = settleEdit(shown.text, shown.tokens, "hi @Ad there", 6, true);
    expect(undo).toMatchObject({ text: "hi @Ad there", caret: null });
  });
  test("unitAtCaret: Backspace after, Delete before, nothing inside or with a selection", () => {
    const shown = open(`x ${at("Ada")} y`);
    expect(unitAtCaret(shown.text, shown.tokens, 6, 6, "Backspace")).toEqual([2, 6]);
    expect(unitAtCaret(shown.text, shown.tokens, 2, 2, "Delete")).toEqual([2, 6]);
    expect(unitAtCaret(shown.text, shown.tokens, 4, 4, "Backspace")).toBeNull();
    expect(unitAtCaret(shown.text, shown.tokens, 2, 6, "Backspace")).toBeNull();
    expect(unitAtCaret(shown.text, [] as MentionToken[], 6, 6, "Backspace")).toBeNull();
  });
});

// ---- In the box ----

const person = (id: string, displayName: string): MentionCandidate => ({ id, displayName, avatarUrl: null, canRead: true });
const peoplePath = (q: string) => `/people/mentionable?${new URLSearchParams({ kind: "card", id: "k1", limit: String(MENTIONABLE_LIMIT_DEFAULT), q })}`;
const people = () => ({ [`GET ${peoplePath("ad")}`]: () => ({ people: [person(ada, "Ada")] }), [`GET ${peoplePath("le")}`]: () => ({ people: [person(lena, "Lena Fisch")] }) });
/** A native edit as the browser makes it: its text and caret, then an input event of `inputType`. */
const setNative = (element: HTMLTextAreaElement, text: string, caret: number, inputType = "insertText", isComposing = false) => {
  element.dispatchEvent(new InputEvent("beforeinput", { inputType, isComposing, bubbles: true, cancelable: true }));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, text);
  element.setSelectionRange(caret, caret);
  element.dispatchEvent(new InputEvent("input", { inputType, isComposing, bubbles: true }));
};
async function type(element: HTMLTextAreaElement, text: string) {
  for (const char of text) await act(async () => {
    element.focus();
    const start = element.selectionStart;
    setNative(element, element.value.slice(0, start) + char + element.value.slice(element.selectionEnd), start + 1);
  });
}
const caretAt = async (element: HTMLTextAreaElement, where: number) => { await act(async () => { element.setSelectionRange(where, where); element.dispatchEvent(new Event("select", { bubbles: true })); }); };
const wait = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
async function pick(element: HTMLTextAreaElement) {
  await wait(200);
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await wait(30);
}
let stored = "";
function Host({ initial = "" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  stored = value;
  return <MentionTextarea target={{ kind: "card", id: "k1" }} noun="card" friendlyMentions value={value} onValueChange={setValue} aria-label="Write a comment" />;
}
const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Write a comment"]')!;
afterEach(() => { delete (document as { execCommand?: unknown }).execCommand; });

test("an existing comment with glued mentions: editing an unrelated word keeps every mention", async () => {
  mockApi(people());
  const body = `${at("Ada")}s typo, x${at("Ada")} typo, cc:${at("Ada")} and "${at("Lena Fisch", lena)}" and ${at("Ada")} ok`;
  await render(<Host initial={body} />);
  const element = box();
  expect(element.value).toBe(`${at("Ada")}s typo, x${at("Ada")} typo, cc:${at("Ada")} and "${at("Lena Fisch", lena)}" and @Ada ok`);
  // Fix the first "typo" to "type".
  await caretAt(element, element.value.indexOf("typo") + 4);
  await act(async () => { const where = element.selectionStart; setNative(element, element.value.slice(0, where - 1) + element.value.slice(where), where - 1, "deleteContentBackward"); });
  await type(element, "e");
  expect(stored).toBe(body.replace("s typo", "s type"));
});

test("typing inside a picked name, Delete before one, a cut over half of one; the post holds exactly the survivors", async () => {
  mockApi(people());
  await render(<Host />);
  const element = box();
  await type(element, "@ad");
  await pick(element);
  await type(element, "and @le");
  await pick(element);
  await type(element, "go");
  expect(element.value).toBe("@Ada and @Lena Fisch go");
  // Typing inside "Lena": the mention goes, the typed letter stays, the caret after it.
  await caretAt(element, "@Ada and @Le".length);
  await type(element, "x");
  expect(element.value).toBe("@Ada and x go");
  expect(element.selectionStart).toBe("@Ada and x".length);
  expect(stored).toBe(`${at("Ada")} and x go`);
  // Delete right before "@Ada" (position 0): the whole mention.
  await caretAt(element, 0);
  await act(async () => { setNative(element, element.value.slice(1), 0, "deleteContentForward"); });
  expect(element.value).toBe(" and x go");
  expect(stored).toBe(" and x go");
  // Pick again at the end, then cut across half of it.
  await caretAt(element, element.value.length);
  await type(element, " @le");
  await pick(element);
  expect(stored).toBe(` and x go ${at("Lena Fisch", lena)} `);
  const from = element.value.indexOf("Fisch");
  await act(async () => { setNative(element, element.value.slice(0, from), from, "deleteByCut"); });
  expect(element.value).toBe(" and x go ");
  expect(stored).toBe(" and x go ");
});

test("A3: a pick goes through the browser's editing, so its undo takes the pick back as one step", async () => {
  mockApi(people());
  const history: string[] = [];
  // A stand-in for the browser's own editing: insertText fires beforeinput/input as a keystroke does.
  (document as { execCommand?: unknown }).execCommand = (command: string, _ui: boolean, value = "") => {
    const element = document.activeElement as HTMLTextAreaElement;
    history.push(element.value);
    const start = element.selectionStart;
    const text = element.value.slice(0, start) + (command === "insertText" ? value : "") + element.value.slice(element.selectionEnd);
    setNative(element, text, start + (command === "insertText" ? value.length : 0), command === "insertText" ? "insertText" : "deleteContent");
    return true;
  };
  await render(<Host />);
  const element = box();
  await type(element, "Hi @ad");
  await pick(element);
  expect(element.value).toBe("Hi @Ada ");
  expect(stored).toBe(`Hi ${at("Ada")} `);
  expect(history).toEqual(["Hi @ad"]);
  // Ctrl+Z (the browser's history): the query comes back, no mention, nothing else removed.
  await act(async () => { setNative(element, history.pop()!, 6, "historyUndo"); });
  expect(element.value).toBe("Hi @ad");
  expect(stored).toBe("Hi @ad");
  // Backspace right after a whole mention is one browser edit too.
  await act(async () => { setNative(element, "Hi ", 3, "deleteContentBackward"); });
  await type(element, "@ad");
  await pick(element);
  await act(async () => { setNative(element, "Hi @Ada", 7, "deleteContentBackward"); });
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })); });
  expect(element.value).toBe("Hi ");
  expect(stored).toBe("Hi ");
  expect(history.at(-1)).toBe("Hi @Ada");
});

test("D1736: a mention glued to what is left after a removal goes too, never a token stored as plain text", () => {
  const id = "00000002-0000-4000-8000-00000000000b";
  const shown = showStored(`${at("a)b(", id)}${at("a)b(", id)}`);
  expect(shown.text).toBe("@a)b(@a)b(");
  const next = settleEdit(shown.text, shown.tokens, `Ada${shown.text.slice(3)}`, 3);
  expect(next).toEqual({ text: "Ada", tokens: [], caret: 3 });
});

// ---- Undo and redo (D1741) ----

/**
 * A stand-in for the browser's own editing and its undo stack: execCommand edits as a keystroke does;
 * undo and redo bring back text only (never the box's tokens), with an input event of historyUndo or
 * historyRedo. `mark` records the text before a run of typing, as the browser groups typing into one step.
 */
function standInBrowser(change: (insert: string, element: HTMLTextAreaElement) => string = (insert) => insert) {
  const undo: string[] = [];
  const redo: string[] = [];
  const calls: string[] = [];
  (document as { execCommand?: unknown }).execCommand = (command: string, _ui: boolean, value = "") => {
    const element = document.activeElement as HTMLTextAreaElement;
    calls.push(command);
    undo.push(element.value);
    redo.length = 0;
    const start = element.selectionStart;
    const insert = command === "insertText" ? change(value, element) : "";
    setNative(element, element.value.slice(0, start) + insert + element.value.slice(element.selectionEnd), start + insert.length, command === "insertText" ? "insertText" : "deleteContentBackward");
    return true;
  };
  const step = async (element: HTMLTextAreaElement, inputType: "historyUndo" | "historyRedo") => {
    const [from, to] = inputType === "historyUndo" ? [undo, redo] : [redo, undo];
    const text = from.pop();
    if (text === undefined) throw new Error(`nothing to ${inputType}`);
    to.push(element.value);
    const edit = textEdit(element.value, text);
    await act(async () => { setNative(element, text, edit ? edit.newEnd : text.length, inputType); });
  };
  return {
    calls,
    mark: (element: HTMLTextAreaElement) => { undo.push(element.value); redo.length = 0; },
    undo: (element: HTMLTextAreaElement) => step(element, "historyUndo"),
    redo: (element: HTMLTextAreaElement) => step(element, "historyRedo")
  };
}
const backspace = (element: HTMLTextAreaElement) => act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })); });
let replaceValue: (value: string) => void = () => undefined;
function ResettableHost() {
  const [value, setValue] = useState("");
  stored = value;
  replaceValue = setValue;
  return <MentionTextarea target={{ kind: "card", id: "k1" }} noun="card" friendlyMentions value={value} onValueChange={setValue} aria-label="Write a comment" />;
}

test("pick, Ctrl+Z, Ctrl+Shift+Z: the redone name is the live mention again, with its id", async () => {
  mockApi(people());
  const browser = standInBrowser();
  await render(<Host />);
  const element = box();
  browser.mark(element);
  await type(element, "Hi @ad");
  await pick(element);
  expect(stored).toBe(`Hi ${at("Ada")} `);
  await browser.undo(element);
  expect(element.value).toBe("Hi @ad");
  expect(stored).toBe("Hi @ad");
  await browser.redo(element);
  expect(element.value).toBe("Hi @Ada ");
  expect(stored).toBe(`Hi ${at("Ada")} `);
  // Back to the empty box and forward again.
  await browser.undo(element);
  await browser.undo(element);
  expect(stored).toBe("");
  await browser.redo(element);
  await browser.redo(element);
  expect(stored).toBe(`Hi ${at("Ada")} `);
});

test("Backspace takes the mention whole; Ctrl+Z brings it back live, Ctrl+Shift+Z takes it again", async () => {
  mockApi(people());
  const browser = standInBrowser();
  await render(<Host />);
  const element = box();
  await type(element, "Hi @ad");
  await pick(element);
  browser.mark(element);
  await act(async () => { setNative(element, "Hi @Ada", 7, "deleteContentBackward"); });
  await backspace(element);
  expect(element.value).toBe("Hi ");
  expect(stored).toBe("Hi ");
  await browser.undo(element);
  expect(element.value).toBe("Hi @Ada");
  expect(stored).toBe(`Hi ${at("Ada")}`);
  await browser.redo(element);
  expect(element.value).toBe("Hi ");
  expect(stored).toBe("Hi ");
});

test("several undo and redo steps over two mentions keep each one's id", async () => {
  mockApi(people());
  const browser = standInBrowser();
  await render(<Host />);
  const element = box();
  browser.mark(element);
  await type(element, "@ad");
  await pick(element);
  browser.mark(element);
  await type(element, "and @le");
  await pick(element);
  const both = `${at("Ada")} and ${at("Lena Fisch", lena)} `;
  expect(stored).toBe(both);
  await browser.undo(element);
  expect(stored).toBe(`${at("Ada")} and @le`);
  await browser.undo(element);
  expect(element.value).toBe("@Ada ");
  expect(stored).toBe(`${at("Ada")} `);
  await browser.undo(element);
  expect(stored).toBe("@ad");
  await browser.redo(element);
  expect(stored).toBe(`${at("Ada")} `);
  await browser.redo(element);
  await browser.redo(element);
  expect(element.value).toBe("@Ada and @Lena Fisch ");
  expect(stored).toBe(both);
  // Backspace takes Lena whole, then Ada; two undos bring both back.
  await act(async () => { setNative(element, "@Ada and @Lena Fisch", 20, "deleteContentBackward"); });
  await backspace(element);
  await act(async () => { element.setSelectionRange(4, 4); });
  await backspace(element);
  expect(element.value).toBe(" and ");
  await browser.undo(element);
  await browser.undo(element);
  expect(element.value).toBe("@Ada and @Lena Fisch");
  expect(stored).toBe(`${at("Ada")} and ${at("Lena Fisch", lena)}`);
});

test("after the host replaces the value, an undo into the old text never shows a name that looks linked", async () => {
  mockApi(people());
  const browser = standInBrowser();
  await render(<ResettableHost />);
  const element = box();
  browser.mark(element);
  await type(element, "Hi @ad");
  await pick(element);
  expect(stored).toBe(`Hi ${at("Ada")} `);
  // Posted: the host clears the box; the browser may keep its own undo stack.
  await act(async () => { replaceValue(""); });
  expect(element.value).toBe("");
  await browser.undo(element);
  expect(element.value).toBe("Hi @ad");
  expect(stored).toBe("Hi @ad");
  // A browser step that brings the picked text back: the box has no entry for it, so "@Ada" goes.
  await act(async () => { setNative(element, "Hi @Ada ", 8, "historyRedo"); });
  expect(element.value).toBe("Hi  ");
  expect(stored).toBe("Hi  ");
  await act(async () => { replaceValue(""); });
  await act(async () => { setNative(element, "Hi @Ada there", 13, "historyUndo"); });
  expect(element.value).toBe("Hi  there");
  expect(stored).toBe("Hi  there");
  // A name typed by hand stays as typed.
  await act(async () => { replaceValue(""); });
  await type(element, "@Ada x");
  expect(element.value).toBe("@Ada x");
});

test("a beforeinput of an undo with no input after it does not make the next keystroke an undo", async () => {
  mockApi(people());
  await render(<Host initial={`a ${at("Ada")} b`} />);
  const element = box();
  await act(async () => { element.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true })); });
  await caretAt(element, 4);
  // An input with no beforeinput of its own (the emoji button's insert is one): "x" inside the name.
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, "a @Axda b");
    element.setSelectionRange(5, 5);
    element.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
  });
  expect(element.value).toBe("a x b");
  expect(stored).toBe("a x b");
});

test("IME: nothing is settled while composing; at compositionend the edit is settled once", async () => {
  mockApi(people());
  await render(<Host initial={`a ${at("Ada")} b`} />);
  const element = box();
  const compose = (text: string, caret: number) => act(async () => { setNative(element, text, caret, "insertCompositionText", true); });
  // Composing glued to the name: the box follows the text as it is, the stored value waits.
  await compose("a @Adaś b", 7);
  expect(element.value).toBe("a @Adaś b");
  expect(stored).toBe(`a ${at("Ada")} b`);
  await compose("a @Adaśc b", 8);
  expect(element.value).toBe("a @Adaśc b");
  await act(async () => { element.dispatchEvent(new Event("compositionend", { bubbles: true })); });
  expect(element.value).toBe("a śc b");
  expect(stored).toBe("a śc b");
});

test("IME away from a mention keeps it; the stored text follows at compositionend", async () => {
  mockApi(people());
  await render(<Host initial={`${at("Ada")} b`} />);
  const element = box();
  await act(async () => { setNative(element, "@Ada bに", 7, "insertCompositionText", true); });
  expect(stored).toBe(`${at("Ada")} b`);
  await act(async () => { element.dispatchEvent(new Event("compositionend", { bubbles: true })); });
  expect(element.value).toBe("@Ada bに");
  expect(stored).toBe(`${at("Ada")} bに`);
});

// ---- A box without friendlyMentions (note comments, goals, CRM, questions) ----

const changes: string[] = [];
function PlainHost({ initial = "", max }: { initial?: string; max?: number }) {
  const [value, setValue] = useState(initial);
  stored = value;
  return <MentionTextarea target={{ kind: "card", id: "k1" }} noun="card" value={value} maxLength={max} onValueChange={(next) => { changes.push(next); setValue(next); }} aria-label="Write a comment" />;
}

test("without the flag a pick is one change with the stored syntax, through the browser's editing", async () => {
  mockApi(people());
  const browser = standInBrowser();
  await render(<PlainHost />);
  const element = box();
  await type(element, "Hi @ad");
  changes.length = 0;
  await pick(element);
  expect(changes).toEqual([`Hi ${at("Ada")} `]);
  expect(browser.calls).toEqual(["insertText"]);
  expect(element.selectionStart).toBe(`Hi ${at("Ada")} `.length);
});

test("near maxlength a pick is written whole, never cut off by the browser", async () => {
  mockApi(people());
  // The browser cuts inserted text at maxlength.
  const browser = standInBrowser((insert, element) => insert.slice(0, Math.max(0, element.maxLength - element.value.length + element.selectionEnd - element.selectionStart)));
  const filled = "x".repeat(87);
  await render(<PlainHost initial={filled} max={100} />);
  const element = box();
  await caretAt(element, filled.length);
  await type(element, " @ad");
  changes.length = 0;
  await pick(element);
  expect(browser.calls).toEqual([]);
  expect(changes).toEqual([`${filled} ${at("Ada")} `]);
  expect(stored).toBe(`${filled} ${at("Ada")} `);
});

test("a pick the browser wrote differently is written as expected", async () => {
  mockApi(people());
  // A browser that drops the last character it was given.
  const browser = standInBrowser((insert) => insert.slice(0, -1));
  await render(<PlainHost />);
  const element = box();
  await type(element, "Hi @ad");
  await pick(element);
  expect(browser.calls).toEqual(["insertText"]);
  expect(stored).toBe(`Hi ${at("Ada")} `);
  expect(changes.at(-1)).toBe(`Hi ${at("Ada")} `);
});

test("after Ctrl+Z brings a mention back, the browser's selection over it collapses to its end, so the next key adds to it", async () => {
  mockApi(people());
  standInBrowser();
  await render(<Host />);
  const element = box();
  await type(element, "Hi @ad");
  await pick(element);
  await act(async () => { setNative(element, "Hi @Ada", 7, "deleteContentBackward"); });
  await backspace(element);
  expect(element.value).toBe("Hi ");
  // Chrome's undo: the text comes back selected.
  await act(async () => {
    element.dispatchEvent(new InputEvent("beforeinput", { inputType: "historyUndo", bubbles: true, cancelable: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, "Hi @Ada");
    element.setSelectionRange(3, 7);
    element.dispatchEvent(new InputEvent("input", { inputType: "historyUndo", bubbles: true }));
  });
  expect(stored).toBe(`Hi ${at("Ada")}`);
  expect([element.selectionStart, element.selectionEnd]).toEqual([7, 7]);
  await type(element, " ok");
  expect(stored).toBe(`Hi ${at("Ada")} ok`);
});
