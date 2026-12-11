import { describe, expect, test } from "bun:test";
import { popoverPlace } from "../src/ui/caretPopover";

/**
 * Note comments (TODO L134): the @mention list must leave the comment box's Send row visible. The
 * rule is opt-in (`keepClear`); without it every host places the list exactly as before.
 */
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 900 };

describe("popoverPlace with a band to keep clear", () => {
  test("a list under the caret that would cover the Send row goes above the caret", () => {
    // The last box of a long thread: caret at 500, Send row 540-580, list 220 tall (room below it too).
    const caret = { left: 40, top: 500, height: 20 };
    expect(popoverPlace(caret, phone, 220).top).toBe(526); // before: under the caret, over the row
    expect(popoverPlace(caret, phone, 220, { top: 540, bottom: 580 }).top).toBe(500 - 220 - 6);
  });

  test("in an empty panel (the box near the top, no room above) the list goes under the Send row", () => {
    const caret = { left: 40, top: 120, height: 20 };
    const placed = popoverPlace(caret, desktop, 220, { top: 160, bottom: 200 });
    expect(placed.top).toBe(206);
    expect(placed.top).toBeGreaterThanOrEqual(200);
  });

  test("a list that already clears the row stays under the caret", () => {
    const caret = { left: 40, top: 120, height: 20 };
    // The row is far below the list.
    expect(popoverPlace(caret, desktop, 200, { top: 700, bottom: 740 }).top).toBe(146);
  });

  test("a row above the caret (not below it) changes nothing", () => {
    const caret = { left: 40, top: 300, height: 20 };
    expect(popoverPlace(caret, desktop, 200, { top: 100, bottom: 140 })).toEqual(popoverPlace(caret, desktop, 200));
  });

  test("with room for neither, the old placement", () => {
    const caret = { left: 40, top: 60, height: 20 };
    const tiny = { width: 390, height: 400 };
    expect(popoverPlace(caret, tiny, 300, { top: 100, bottom: 140 })).toEqual(popoverPlace(caret, tiny, 300));
  });
});

describe("hosts", () => {
  test("only note comments opt in: card comments and other boxes keep the old placement", async () => {
    const panel = await Bun.file(new URL("../src/notes/comments/CommentsPanel.tsx", import.meta.url)).text();
    expect(panel.match(/keepActionsClear/g)?.length).toBe(2);
    const timeline = await Bun.file(new URL("../src/ui/activity/ItemTimeline.tsx", import.meta.url)).text();
    // The card's own composer (ItemTimeline's list) does not pass it.
    expect(timeline).toContain('const composer = canComment && <CommentBox target={target} label="Add a comment" submitLabel="Comment" files onSubmit=');
    expect(timeline).toContain("keepActionsClear = false");
  });
});
