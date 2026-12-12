import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { act, useState } from "react";
import { installDom, render } from "./support/dom";
import { savedTop, useViewScroll, VIEW_SCROLL_STATE, withSavedTop } from "../src/messages/viewScroll";

/**
 * MSG-L (D1625): a place saved beyond the first page is reached by loading the next pages (re-applied
 * only further down), given up at the user's first own input or after RESTORE_PAGES pages; and the timed
 * write never lands in a dialog's sentinel entry (same href, another depth).
 */

installDom("http://nook.test/messages");

const PAGE = 1000;
const CLIENT = 700;
let pagesLoaded = 1;
let asks = 0;

let queued: (() => void)[] = [];
/** A paged view: each page adds 1000 px; a page asked for arrives when the test lets it (`arrive`). */
function PagedView({ viewKey }: { viewKey: string }) {
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState(false);
  pagesLoaded = pages;
  const loadMore = () => { asks += 1; setMore(true); queued.push(() => { setPages((value) => value + 1); setMore(false); }); };
  const scroll = useViewScroll<HTMLDivElement>(viewKey, true, { hasNext: pages < 20, loading: more, loadMore });
  return <div data-testid="scroller" data-pages={pages} {...scroll}><p>rows</p></div>;
}

// happy-dom has no layout: a scroller with `data-pages` is as high as its pages.
let proto: HTMLDivElement;
beforeAll(() => {
  proto = HTMLDivElement.prototype;
  Object.defineProperty(proto, "scrollHeight", { configurable: true, get(this: HTMLElement) { return this.dataset.pages ? Number(this.dataset.pages) * PAGE : 0; } });
  Object.defineProperty(proto, "clientHeight", { configurable: true, get(this: HTMLElement) { return this.dataset.pages ? CLIENT : 0; } });
});
afterAll(() => {
  delete (proto as unknown as Record<string, unknown>).scrollHeight;
  delete (proto as unknown as Record<string, unknown>).clientHeight;
});

/** Lets every page asked for arrive, one at a time, until none is asked for. */
const settle = async () => {
  for (let i = 0; i < 20 && queued.length; i += 1) { const arrive = queued.shift()!; await act(async () => { arrive(); }); }
};
async function mount(viewKey: string, place: number, path: string) {
  pagesLoaded = 1; asks = 0; queued = [];
  history.replaceState(withSavedTop({ "mynotes.depth": 2 }, viewKey, place), "", path);
  const view = await render(<PagedView viewKey={viewKey} />);
  return view.container.querySelector<HTMLDivElement>("[data-testid=scroller]")!;
}

describe("MSG-L scroll restore beyond the first page (D1625)", () => {
  test("loads the next pages and lands on the saved place, only ever moving down", async () => {
    const restore = history.state;
    try {
      const scroller = await mount("threads", 2500, "/messages/threads");
      let last = scroller.scrollTop;
      const seen = [last];
      Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => last, set: (value: number) => { last = value; seen.push(value); } });
      expect(last).toBe(300); // page 1 reaches 1000 - 700
      await settle();
      expect(scroller.scrollTop).toBe(2500);
      expect(pagesLoaded).toBe(4);
      expect(seen.every((value, index) => index === 0 || value > seen[index - 1]!)).toBe(true);
      // Reached: content or renders later never move it, nothing more is loaded.
      const asked = asks;
      scroller.scrollTop = 900;
      await settle();
      expect(scroller.scrollTop).toBe(900);
      expect(asks).toBe(asked);
    } finally { history.replaceState(restore, "", "/messages"); }
  });

  test("never more than five pages to reach it", async () => {
    const restore = history.state;
    try {
      await mount("mentions", 50_000, "/messages/mentions");
      await settle();
      expect(asks).toBe(5);
      expect(pagesLoaded).toBe(6);
    } finally { history.replaceState(restore, "", "/messages"); }
  });

  test("given up at the user's first own input (a wheel, a press)", async () => {
    const restore = history.state;
    try {
      for (const input of [() => new WheelEvent("wheel", { bubbles: true }), () => new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })]) {
        const scroller = await mount("search:x", 50_000, "/messages/search");
        expect(asks).toBe(1);
        await act(async () => { scroller.querySelector("p")!.dispatchEvent(input()); });
        await settle();
        expect(asks).toBe(1);
        expect(pagesLoaded).toBe(2);
      }
    } finally { history.replaceState(restore, "", "/messages"); }
  });

  test("the timed write skips a dialog's sentinel entry (same href, another depth)", async () => {
    const restore = history.state;
    try {
      history.replaceState({ "mynotes.depth": 1 }, "", "/messages/threads");
      function Plain() { const scroll = useViewScroll<HTMLDivElement>("threads", true); return <div data-testid="plain" {...scroll} />; }
      const view = await render(<Plain />);
      const scroller = view.container.querySelector<HTMLDivElement>("[data-testid=plain]")!;
      scroller.scrollTop = 300;
      await act(async () => { scroller.dispatchEvent(new Event("scroll")); });
      // A dialog opens before the timed write: its sentinel keeps the href, one deeper.
      history.pushState({ "mynotes.depth": 2, dialog: true }, "", window.location.href);
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
      expect((history.state as Record<string, unknown>)[VIEW_SCROLL_STATE]).toBeUndefined();
      // Back on the view's own entry, a scroll is written as before.
      history.replaceState({ "mynotes.depth": 1 }, "", window.location.href);
      await act(async () => { scroller.dispatchEvent(new Event("scroll")); });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 220)); });
      expect(savedTop(history.state, "threads")).toBe(300);
    } finally { history.replaceState(restore, "", "/messages"); }
  });
});
