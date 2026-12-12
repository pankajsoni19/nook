import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRef } from "react";
import { installDom, render } from "./support/dom";
import { FormatBar } from "../src/messages/FormatBar";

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
