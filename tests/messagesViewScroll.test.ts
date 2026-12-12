import { describe, expect, test } from "bun:test";
import { RESTORE_PAGES, restoreStep, restoreTop, savedTop, VIEW_SCROLL_STATE, withSavedTop } from "../src/messages/viewScroll";

/**
 * MSG-K (D1623): the Threads, Mentions, Search and Pins places kept in the history entry. Only the entry
 * they were written in reads them back: the view's key and the entry's depth (the shell's `mynotes.depth`)
 * must both match, so a copy the shell carried into a newer entry is not a place, and a fresh visit
 * starts at the top.
 */

const DEPTH = "mynotes.depth";

describe("the view's place in the history entry", () => {
  test("written with the entry's depth, every other key kept, read back by the same view only", () => {
    const state = { [DEPTH]: 3, other: "kept" };
    const next = withSavedTop(state, "threads", 812.6);
    expect(next).toEqual({ [DEPTH]: 3, other: "kept", [VIEW_SCROLL_STATE]: { key: "threads", depth: 3, top: 813 } });
    expect(state).toEqual({ [DEPTH]: 3, other: "kept" });
    expect(savedTop(next, "threads")).toBe(813);
    expect(savedTop(next, "mentions")).toBeNull();
  });

  test("a copy carried into a newer entry (another depth) is not that entry's place", () => {
    const saved = withSavedTop({ [DEPTH]: 3 }, "threads", 400);
    expect(savedTop({ ...saved, [DEPTH]: 4 }, "threads")).toBeNull();
    expect(savedTop({ ...saved, [DEPTH]: 5 }, "threads")).toBeNull();
    expect(savedTop(saved, "threads")).toBe(400);
  });

  test("no state, the first entry, the top, or nonsense: no place", () => {
    expect(savedTop(null, "threads")).toBeNull();
    expect(savedTop(undefined, "threads")).toBeNull();
    expect(savedTop("x", "threads")).toBeNull();
    expect(savedTop(withSavedTop(null, "threads", 0), "threads")).toBeNull();
    expect(savedTop(withSavedTop(null, "threads", 120), "threads")).toBe(120);
    expect(savedTop({ [VIEW_SCROLL_STATE]: { key: "threads", depth: 0, top: "12" } }, "threads")).toBeNull();
    expect(savedTop({ [VIEW_SCROLL_STATE]: { key: "threads", depth: 0, top: Number.NaN } }, "threads")).toBeNull();
    expect(withSavedTop(null, "pins:c1", -5)[VIEW_SCROLL_STATE]).toEqual({ key: "pins:c1", depth: 0, top: 0 });
  });

  test("restored as far as the content now reaches", () => {
    expect(restoreTop(500, { scrollHeight: 2000, clientHeight: 700 })).toBe(500);
    expect(restoreTop(1800, { scrollHeight: 2000, clientHeight: 700 })).toBe(1300);
    expect(restoreTop(300, { scrollHeight: 500, clientHeight: 700 })).toBe(0);
  });
});

describe("MSG-L (D1625): a place beyond the loaded pages", () => {
  const page1 = { scrollHeight: 1500, clientHeight: 700 };
  test("kept and the next page asked for while short of it and a next page exists", () => {
    expect(restoreStep(2400, page1, { hasNext: true, loading: false }, 0)).toEqual({ top: 800, keep: true, loadNext: true });
    // A page is loading: kept, nothing more asked.
    expect(restoreStep(2400, page1, { hasNext: true, loading: true }, 1)).toEqual({ top: 800, keep: true, loadNext: false });
  });
  test("re-applied further down as pages arrive, dropped once reached", () => {
    expect(restoreStep(2400, { scrollHeight: 2300, clientHeight: 700 }, { hasNext: true, loading: false }, 1)).toEqual({ top: 1600, keep: true, loadNext: true });
    expect(restoreStep(2400, { scrollHeight: 3800, clientHeight: 700 }, { hasNext: true, loading: false }, 2)).toEqual({ top: 2400, keep: false, loadNext: false });
  });
  test("dropped with no next page, no paging, or after the page bound", () => {
    expect(restoreStep(2400, page1, { hasNext: false, loading: false }, 0)).toEqual({ top: 800, keep: false, loadNext: false });
    expect(restoreStep(2400, page1, null, 0)).toEqual({ top: 800, keep: false, loadNext: false });
    expect(RESTORE_PAGES).toBe(5);
    expect(restoreStep(2400, page1, { hasNext: true, loading: false }, RESTORE_PAGES)).toEqual({ top: 800, keep: false, loadNext: false });
  });
});
