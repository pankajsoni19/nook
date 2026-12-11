import { expect, test } from "bun:test";
import { LINT_LIMITS } from "../scripts/buttonMetrics";

/**
 * The button lint's two leftovers (TODO): the running timer chip's Stop (and Pause) button is a 44 px
 * target on touch screens while the chip keeps its size, and the Bin's row actions have 12 px side
 * padding.
 */
const css = (path: string) => Bun.file(new URL(`../src/${path}`, import.meta.url)).text();
const px = (rule: string, property: string) => {
  const found = new RegExp(`(?:^|[;{\\s])${property}:\\s*(-?\\d+)px`).exec(rule);
  return found ? Number(found[1]) : null;
};

test("the timer chip's buttons: a 44 px target on touch screens, the same 30 px in the chip's layout", async () => {
  const sheet = await css("ui/workspace.css");
  const base = /\n\.ui-timer-button \{([^}]*)\}/.exec(sheet)![1]!;
  expect(px(base, "width")).toBe(30);
  const touch = /@media \(pointer: coarse\), \(max-width: 760px\) \{\s*\.ui-timer-button \{([^}]*)\}/.exec(sheet);
  expect(touch).not.toBeNull();
  const rule = touch![1]!;
  const size = px(rule, "width")!;
  expect(size).toBeGreaterThanOrEqual(LINT_LIMITS.target);
  expect(px(rule, "height")).toBe(size);
  // What the button takes in the chip's row is unchanged, and the hover circle stays 30 px.
  expect(size + 2 * px(rule, "margin")!).toBe(30);
  expect(size - 2 * px(rule, "padding")!).toBe(30);
  expect(rule).toContain("background-clip: content-box");
  // The drawer's timer row keeps its own plain 44 px buttons.
  expect(await css("shell/sidebar.css")).toContain(".app-drawer .app-sidebar-timer .ui-timer-button { margin: 0; padding: 0; background-clip: border-box; }");
});

test("the Bin's row actions have the lint's side padding", async () => {
  const rule = /\.bin-action \{([^}]*)\}/.exec(await css("bin/bin.css"))![1]!;
  expect(rule).toContain(`padding: 0 ${LINT_LIMITS.paddingInline}px;`);
});
