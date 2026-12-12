import { afterEach, expect, jest, test } from "bun:test";
import { installDom } from "./support/dom";

/**
 * BL-8: the person's own search pause (`SEARCH_BUSY`, reason `cooldown`) counts down from when the
 * answer arrived, once a second, then says search works again. Screen readers hear it twice (shown,
 * ended), never every second. It never searches by itself.
 */
installDom("http://nook.test/notes");
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ApiError } = await import("../src/api");
const { SearchPauseNotice, searchPauseOf, sectionsPauseOf, searchPauseText } = await import("../src/ui/SearchPauseNotice");

const T0 = new Date("2026-12-12T10:00:00.000Z").getTime();
afterEach(() => { jest.useRealTimers(); });

function mount(node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(node); });
  return { container, root, rerender: (next: React.ReactNode) => act(() => { root.render(next); }), unmount: () => { act(() => { root.unmount(); }); container.remove(); } };
}
const shown = (container: HTMLElement) => container.querySelector(".search-pause > [aria-hidden=\"true\"]")!.textContent;
const live = (container: HTMLElement) => container.querySelector(".search-pause [aria-live=\"polite\"]")!.textContent;
const tick = (ms = 1000) => act(() => { jest.advanceTimersByTime(ms); });

test("the words: the server's sentence with the seconds left, singular at one, then search works again", () => {
  expect(searchPauseText(20)).toBe("Your last search took too long, so search is paused for you for about 20 seconds. Try more specific words.");
  expect(searchPauseText(1)).toBe("Your last search took too long, so search is paused for you for about 1 second. Try more specific words.");
  expect(searchPauseText(0)).toBe("You can search again now.");
});

test("only a 429 cooldown with a Retry-After is a pause; own_limit, server_busy and too slow are not", () => {
  expect(searchPauseOf(new ApiError("x", 429, { code: "SEARCH_BUSY", reason: "cooldown" }, 20), T0)).toEqual({ seconds: 20, at: T0 });
  expect(searchPauseOf(new ApiError("x", 429, { code: "SEARCH_BUSY", reason: "own_limit" }, 2), T0)).toBeNull();
  expect(searchPauseOf(new ApiError("x", 503, { code: "SEARCH_BUSY", reason: "server_busy" }, 2), T0)).toBeNull();
  expect(searchPauseOf(new ApiError("x", 503, { code: "SEARCH_TOO_SLOW" }), T0)).toBeNull();
  expect(searchPauseOf(new ApiError("x", 429, { code: "SEARCH_BUSY", reason: "cooldown" }), T0)).toBeNull();
  const error = "Your last search took too long, so search is paused for you for about 42 seconds. Try more specific words.";
  expect(sectionsPauseOf([{ code: "SEARCH_BUSY", reason: "cooldown", error, retryAfter: 41 }], T0)).toEqual({ seconds: 41, at: T0 });
  expect(sectionsPauseOf([{ code: "SEARCH_BUSY", reason: "cooldown", error }], T0)).toEqual({ seconds: 42, at: T0 });
  expect(sectionsPauseOf([{ code: "SEARCH_BUSY", reason: "own_limit", error: "x" }], T0)).toBeNull();
});

test("counts 20, 19, … 1 second, then \"You can search again now.\"; the live region changes twice only", () => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  const view = mount(<SearchPauseNotice pause={{ seconds: 20, at: T0 }} />);
  const seen = [shown(view.container)];
  const heard = [live(view.container)];
  expect(seen[0]).toBe(searchPauseText(20));
  for (let second = 1; second <= 21; second += 1) {
    tick();
    seen.push(shown(view.container));
    if (heard.at(-1) !== live(view.container)) heard.push(live(view.container));
  }
  expect(seen.slice(0, 3)).toEqual([searchPauseText(20), searchPauseText(19), searchPauseText(18)]);
  expect(seen[19]).toContain("about 1 second.");
  expect(seen[20]).toBe("You can search again now.");
  expect(seen[21]).toBe("You can search again now.");
  expect(heard).toEqual([searchPauseText(20), "You can search again now."]);
  // The ticking text is for the eye only; the live region is polite and read whole.
  const region = view.container.querySelector(".search-pause [aria-live]")!;
  expect(region.getAttribute("role")).toBe("status");
  expect(region.getAttribute("aria-atomic")).toBe("true");
  // The timer stopped at zero.
  expect(jest.getTimerCount()).toBe(0);
  view.unmount();
});

test("counts from when the answer arrived, not from the render, and a re-render does not start it over", () => {
  jest.useFakeTimers();
  jest.setSystemTime(T0 + 5_000);
  const pause = { seconds: 20, at: T0 };
  const view = mount(<SearchPauseNotice pause={pause} />);
  expect(shown(view.container)).toBe(searchPauseText(15));
  tick(400);
  view.rerender(<SearchPauseNotice pause={{ ...pause }} className="other" />);
  expect(shown(view.container)).toBe(searchPauseText(15));
  tick(600);
  expect(shown(view.container)).toBe(searchPauseText(14));
  // An answer already over says so at once.
  const late = mount(<SearchPauseNotice pause={{ seconds: 3, at: T0 }} />);
  expect(shown(late.container)).toBe("You can search again now.");
  view.unmount();
  late.unmount();
});

test("unmounting clears its timer: no tick runs afterwards", () => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  const ids: unknown[] = [];
  const set = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: () => void, ms?: number) => { const id = set(fn, ms); ids.push(id); return id; }) as typeof setTimeout;
  const cleared: unknown[] = [];
  const clear = globalThis.clearTimeout;
  globalThis.clearTimeout = ((id: unknown) => { cleared.push(id); return clear(id as number); }) as typeof clearTimeout;
  try {
    const view = mount(<SearchPauseNotice pause={{ seconds: 20, at: T0 }} />);
    tick();
    const pending = ids.at(-1);
    view.unmount();
    expect(cleared).toContain(pending);
    const before = ids.length;
    tick(25_000);
    // No tick ran after the unmount (each tick schedules the next one).
    expect(ids.length).toBe(before);
  } finally {
    globalThis.setTimeout = set;
    globalThis.clearTimeout = clear;
  }
});
