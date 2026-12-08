/**
 * D1709: a note's draft save still waiting on its 900 ms debounce is sent when the page is left
 * (pagehide: Back or Forward to another page load, a closed tab), when the tab is hidden, and when
 * the owner unmounts, through the same save the timer would have made (never a publish). Nothing
 * waiting means nothing is sent, and a flushed save is not sent again by the timer.
 */
import { expect, test } from "bun:test";
import { installDom, render } from "./support/dom";

installDom("http://nook.test/notes/all");
const { useDraftAutosave } = await import("../src/notes/useDraftAutosave");

type Saved = string[];
function Editor({ text, loaded, saves, delay = 50 }: { text: string; loaded: string; saves: Saved; delay?: number }) {
  // A new save per text, as App's saveDraft is (it closes over the markdown it sends).
  const save = async () => { saves.push(text); };
  useDraftAutosave({ dirty: text !== loaded, save: useMemoSave(save, text), delay });
  return <p>{text}</p>;
}
// Stable per text, like a useCallback over the markdown.
const cache = new Map<string, () => Promise<void>>();
function useMemoSave(save: () => Promise<void>, text: string) {
  if (!cache.has(text)) cache.set(text, save);
  return cache.get(text)!;
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("unmount with a save waiting sends it once, with the newest text", async () => {
  cache.clear();
  const saves: Saved = [];
  const view = await render(<Editor text="a" loaded="" saves={saves} />);
  await view.rerender(<Editor text="ab" loaded="" saves={saves} />);
  await view.unmount();
  expect(saves).toEqual(["ab"]);
  await wait(120);
  expect(saves).toEqual(["ab"]);
});

test("pagehide sends the waiting save at once, and the timer does not send it again", async () => {
  cache.clear();
  const saves: Saved = [];
  const view = await render(<Editor text="hello" loaded="" saves={saves} delay={500} />);
  window.dispatchEvent(new Event("pagehide"));
  expect(saves).toEqual(["hello"]);
  window.dispatchEvent(new Event("pagehide"));
  await wait(600);
  expect(saves).toEqual(["hello"]);
  await view.unmount();
  expect(saves).toEqual(["hello"]);
});

test("a hidden tab sends the waiting save; a visible one does not", async () => {
  cache.clear();
  const saves: Saved = [];
  const view = await render(<Editor text="x" loaded="" saves={saves} delay={500} />);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(saves).toEqual([]);
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
  expect(saves).toEqual(["x"]);
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  await view.unmount();
  expect(saves).toEqual(["x"]);
});

test("nothing changed: no save on the timer, on pagehide or on unmount", async () => {
  cache.clear();
  const saves: Saved = [];
  const view = await render(<Editor text="same" loaded="same" saves={saves} />);
  window.dispatchEvent(new Event("pagehide"));
  await wait(100);
  await view.unmount();
  expect(saves).toEqual([]);
});

test("the timer saves once after the last change; a later pagehide or unmount sends nothing more", async () => {
  cache.clear();
  const saves: Saved = [];
  const view = await render(<Editor text="a" loaded="" saves={saves} />);
  await view.rerender(<Editor text="ab" loaded="" saves={saves} />);
  await wait(120);
  expect(saves).toEqual(["ab"]);
  window.dispatchEvent(new Event("pagehide"));
  await view.unmount();
  expect(saves).toEqual(["ab"]);
});

test("App's draft autosave goes through the hook with saveDraft (a draft save, never publish)", async () => {
  const source = await Bun.file(new URL("../src/App.tsx", import.meta.url)).text();
  expect(source).toMatch(/useDraftAutosave\(\{ dirty: Boolean\(note\?\.isOwner \|\| note\?\.canEdit\) && markdown !== loadedRef\.current, save: saveDraft,/);
  expect(source).not.toContain("autosaveTimerRef");
});
