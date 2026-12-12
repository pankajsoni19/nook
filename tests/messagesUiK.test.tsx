import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { act, createRef } from "react";
import { installDom, render } from "./support/dom";
import { FormatBar } from "../src/messages/FormatBar";
import { savedTop, useViewScroll, withSavedTop } from "../src/messages/viewScroll";

/**
 * MSG-K (D1623): the formatting row in a narrow box. Under 480 px of box (the phone's message box, the
 * Threads pane's, a narrow inline edit) it is two fixed lines of five, never a sideways scroll, and its
 * placeholder is as high as the two lines; wide boxes keep the one scrolling-free row. The DOM order, and
 * so the Tab order, is the same in both.
 */

installDom("http://nook.test/messages");
const css = readFileSync(new URL("../src/messages/messages.css", import.meta.url), "utf8");
/** The body of the `@container <name> (max-width: 479px)` block holding the format row's rules. */
const narrowBlock = (name: string) => {
  const start = css.indexOf(`@container ${name} (max-width: 479px) {\n  .msg-format-bar`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("\n}\n", start));
};

describe("the format row in a narrow box (CSS)", () => {
  test("message box and inline edit: two lines of five, no sideways scroll, a two-line placeholder", () => {
    expect(css).toContain(".msg-edit { container: msg-edit / inline-size; }");
    expect(css).toContain(".msg-composer { container: msg-composer / inline-size; }");
    for (const name of ["msg-composer", "msg-edit"]) {
      const block = narrowBlock(name);
      expect(block).toContain(".msg-format-bar { display: grid; grid-template-columns: repeat(5, max-content); gap: 2px; overflow: visible; }");
      expect(block).toContain(".msg-format-button:nth-child(6) { margin-left: 0; }");
      // 2 × 30 + 2 on a desktop; 2 × 44 + 2 with the phone's 44 px targets.
      expect(block).toContain(".msg-format-loading .msg-format-bar { height: 62px; }");
      expect(block).toContain("@media (max-width: 760px) { .msg-format-loading .msg-format-bar { height: 90px; } }");
    }
  });

  test("wide boxes keep the single row, and the phone keeps 44 px targets", () => {
    expect(css).toContain(".msg-format-bar { display: flex; align-items: center; gap: 2px; overflow-x: auto; scrollbar-width: none; }");
    expect(css).toContain(".msg-format-button { width: 44px; height: 44px; }");
    expect(css).toContain(".msg-format-loading .msg-format-bar { height: 30px; }");
  });
});

function Scrolled({ viewKey, ready }: { viewKey: string; ready: boolean }) {
  const scroll = useViewScroll<HTMLDivElement>(viewKey, ready);
  return <div className="msg-view-scroll" data-testid="scroller" {...scroll}><p>rows</p></div>;
}
/** Gives the scroller a laid-out size (happy-dom has no layout). */
const sized = (element: HTMLElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, get: () => clientHeight });
};

describe("MSG-K scroll restore for the views (D1623)", () => {
  test("Back to an entry with a place: applied once the content is in, then never again; a fresh entry starts at the top", async () => {
    const restore = history.state;
    try {
      history.replaceState(withSavedTop({ "mynotes.depth": 2 }, "threads", 640), "", "/messages/threads");
      const view = await render(<Scrolled viewKey="threads" ready={false} />);
      const scroller = view.container.querySelector<HTMLDivElement>("[data-testid=scroller]")!;
      sized(scroller, 3000, 700);
      expect(scroller.scrollTop).toBe(0);
      await view.rerender(<Scrolled viewKey="threads" ready />);
      expect(scroller.scrollTop).toBe(640);
      // New content later (a re-render with more rows) does not move it back.
      scroller.scrollTop = 100;
      await view.rerender(<Scrolled viewKey="threads" ready />);
      expect(scroller.scrollTop).toBe(100);
      // Another view's key in the same entry: nothing to restore.
      const other = await render(<Scrolled viewKey="mentions" ready />);
      expect(other.container.querySelector<HTMLDivElement>("[data-testid=scroller]")!.scrollTop).toBe(0);
    } finally { history.replaceState(restore, "", "/messages"); }
  });

  test("a scroll is written into the entry it happened in when a press follows (before the press navigates)", async () => {
    const restore = history.state;
    try {
      history.replaceState({ "mynotes.depth": 1 }, "", "/messages/mentions");
      const view = await render(<Scrolled viewKey="mentions" ready />);
      const scroller = view.container.querySelector<HTMLDivElement>("[data-testid=scroller]")!;
      sized(scroller, 3000, 700);
      scroller.scrollTop = 420;
      await act(async () => { scroller.dispatchEvent(new Event("scroll", { bubbles: false })); });
      expect(savedTop(history.state, "mentions")).toBeNull();
      await act(async () => { scroller.querySelector("p")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); });
      expect(savedTop(history.state, "mentions")).toBe(420);
      expect((history.state as Record<string, unknown>)["mynotes.depth"]).toBe(1);
    } finally { history.replaceState(restore, "", "/messages"); }
  });
});

describe("the format row's DOM and Tab order", () => {
  test("nine buttons in reading order, none taken out of the Tab order or reordered", async () => {
    const textRef = createRef<HTMLTextAreaElement>();
    const view = await render(<div className="msg-composer"><textarea ref={textRef} /><FormatBar textRef={textRef} write={() => {}} linkRequest={0} /></div>);
    const bar = view.container.querySelector('[role="toolbar"][aria-label="Formatting"]')!;
    const buttons = [...bar.querySelectorAll<HTMLButtonElement>("button.msg-format-button")];
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Bold", "Italic", "Strikethrough", "Code", "Link", "Bulleted list", "Numbered list", "Quote", "Code block"]);
    expect(buttons.every((button) => !button.hasAttribute("tabindex") && !button.style.order)).toBe(true);
    // The two lines are the grid's, not wrappers': every button is a direct child of the toolbar.
    expect(buttons.every((button) => button.parentElement === bar)).toBe(true);
  });
});
