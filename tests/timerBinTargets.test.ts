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

test("the timer chip's buttons: a 44 px target on touch screens, the same size in the chip's layout as before", async () => {
  const sheet = await css("ui/workspace.css");
  const base = /\n\.ui-timer-button \{([^}]*)\}/.exec(sheet)![1]!;
  expect(px(base, "width")).toBe(30);
  // Phones (the 760 px block): the button was 40 px; touch screens wider than that keep the 30 px one.
  const phone = /@media \(max-width: 760px\) \{\s*\.ui-timer \{[^}]*\}[\s\S]*?\.ui-timer-button \{([^}]*)\}/.exec(sheet)![1]!;
  const tablet = /@media \(pointer: coarse\) and \(min-width: 761px\) \{\s*\.ui-timer-button \{([^}]*)\}/.exec(sheet)![1]!;
  for (const [rule, before] of [[phone, 40], [tablet, 30]] as const) {
    const size = px(rule, "width")!;
    expect(size).toBeGreaterThanOrEqual(LINT_LIMITS.target);
    expect(px(rule, "height")).toBe(size);
    // What the button takes in the chip's row is unchanged, and the hover circle keeps its size.
    expect(size + 2 * px(rule, "margin")!).toBe(before);
    expect(size - 2 * px(rule, "padding")!).toBe(before);
    expect(rule).toContain("background-clip: content-box");
  }
  // The drawer's timer row keeps its own plain 44 px buttons.
  expect(await css("shell/sidebar.css")).toContain(".app-drawer .app-sidebar-timer .ui-timer-button { margin: 0; padding: 0; background-clip: border-box; }");
});

test("the Bin's row actions have the lint's side padding", async () => {
  const rule = /\.bin-action \{([^}]*)\}/.exec(await css("bin/bin.css"))![1]!;
  expect(rule).toContain(`padding: 0 ${LINT_LIMITS.paddingInline}px;`);
});
