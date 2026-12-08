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

// D1719: the save sent as the page is left waits for at most one PUT and asks for keepalive.
const { serialDraftSave } = await import("../src/notes/serialDraftSave");
const { api, apiRequestInit, setCsrfToken, KEEPALIVE_BODY_LIMIT } = await import("../src/api");

test("the early save is called with { leaving: true }; the timer's save without it", async () => {
  const calls: Array<unknown> = [];
  const saves = new Map<string, (options?: { leaving?: boolean }) => Promise<void>>();
  function Probe({ text, delay }: { text: string; delay: number }) {
    if (!saves.has(text)) saves.set(text, async (options?: { leaving?: boolean }) => { calls.push(options); });
    useDraftAutosave({ dirty: true, save: saves.get(text)!, delay });
    return null;
  }
  const view = await render(<Probe text="t1" delay={20} />);
  await wait(60);
  expect(calls).toEqual([undefined]);
  await view.rerender(<Probe text="t2" delay={500} />);
  window.dispatchEvent(new Event("pagehide"));
  expect(calls).toEqual([undefined, { leaving: true }]);
  await view.unmount();
});

test("a flush during a save in flight sends the newer text after that one PUT, not after its navigation reload", async () => {
  const saving: { current: Promise<boolean> | null } = { current: null };
  const puts: string[] = [];
  const reloads: string[] = [];
  let loaded = "";
  let releaseFirstPut!: () => void;
  const save = (text: string, putDone?: Promise<void>) => serialDraftSave(saving, {
    due: () => text !== loaded,
    skip: () => false,
    put: async () => {
      puts.push(`start ${text}`);
      if (putDone) await putDone;
      loaded = text;
      puts.push(`done ${text}`);
      return true;
    },
    // The navigation reload never answers here: a flush must not wait for it.
    after: () => { reloads.push(text); return new Promise(() => undefined); },
    onError: () => undefined
  });
  void save("first", new Promise((resolve) => { releaseFirstPut = resolve; }));
  await wait(5);
  void save("first and second");
  await wait(5);
  expect(puts).toEqual(["start first"]);
  releaseFirstPut();
  await wait(5);
  expect(puts).toEqual(["start first", "done first", "start first and second", "done first and second"]);
  expect(reloads).toEqual(["first", "first and second"]);
  expect(saving.current).toBeNull();
  // Nothing changed since: a later save sends nothing.
  expect(await save("first and second")).toBe(false);
  expect(puts).toHaveLength(4);
});

test("keepalive is kept for a body up to the limit and dropped above it; CSRF and credentials as usual", () => {
  setCsrfToken("tok");
  const small = apiRequestInit({ method: "PUT", body: JSON.stringify({ markdown: "x".repeat(1000) }), keepalive: true });
  expect(small.keepalive).toBe(true);
  expect(new Headers(small.headers).get("X-CSRF-Token")).toBe("tok");
  expect(small.credentials).toBe("same-origin");
  const large = apiRequestInit({ method: "PUT", body: JSON.stringify({ markdown: "x".repeat(KEEPALIVE_BODY_LIMIT) }), keepalive: true });
  expect(large.keepalive).toBeUndefined();
  expect(new Headers(large.headers).get("X-CSRF-Token")).toBe("tok");
  expect(large.credentials).toBe("same-origin");
  // Bytes, not characters: 30 000 three-byte characters are about 88 KiB.
  expect(apiRequestInit({ method: "PUT", body: "€".repeat(30_000), keepalive: true }).keepalive).toBeUndefined();
  expect(apiRequestInit({ method: "PUT", body: "{}" }).keepalive).toBeUndefined();
  setCsrfToken("");
});

test("a keepalive request the browser refuses with a TypeError is sent again as an ordinary one", async () => {
  const realFetch = globalThis.fetch;
  const seen: Array<{ keepalive?: boolean; csrf: string | null }> = [];
  globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
    seen.push({ keepalive: init.keepalive, csrf: new Headers(init.headers).get("X-CSRF-Token") });
    if (init.keepalive) throw new TypeError("keepalive body over the quota");
    return new Response(JSON.stringify({ revision: 2 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  setCsrfToken("tok");
  try {
    const result = await api<{ revision: number }>("/notes/n1/draft", { method: "PUT", body: "{\"markdown\":\"a\"}", keepalive: true });
    expect(result.revision).toBe(2);
    expect(seen).toEqual([{ keepalive: true, csrf: "tok" }, { keepalive: false, csrf: "tok" }]);
    // Other failures, and requests without keepalive, are not sent twice.
    seen.length = 0;
    globalThis.fetch = (async (_url: string, init: RequestInit = {}) => {
      seen.push({ keepalive: init.keepalive, csrf: null });
      throw new Error("offline");
    }) as typeof fetch;
    await expect(api("/notes/n1/draft", { method: "PUT", body: "{}", keepalive: true })).rejects.toThrow("offline");
    expect(seen).toHaveLength(1);
  } finally {
    globalThis.fetch = realFetch;
    setCsrfToken("");
  }
});
