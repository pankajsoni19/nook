import { expect, test } from "bun:test";

/**
 * D1728: in the phone drawer every row and button is a 44 px target (the sections under an app, the
 * folder trees, Reports' folders and lists, the ⋯ menus, the + buttons, and the timer chip). The
 * drawer's rules in src/shell/sidebar.css are read as written (the test DOM computes no layout); the
 * screenshots at 390 px check them on screen.
 */
const css = await Bun.file(new URL("../src/shell/sidebar.css", import.meta.url)).text();
const rule = (selector: string) => {
  const found = css.split("\n").find((line) => line.startsWith(`${selector} {`));
  if (!found) throw new Error(`no rule for ${selector}`);
  return found;
};
const px = (line: string, property: string) => Number(new RegExp(`(?:^|[ ;{])${property}: (\\d+)px`).exec(line)?.[1] ?? NaN);

test("the drawer's rows, menus and buttons are at least 44 px", () => {
  const targets: Array<[string, string[]]> = [
    [".app-drawer .app-sidebar-link", ["height"]],
    [".app-drawer .app-sidebar-sublink", ["height"]],
    [".app-drawer .app-sidebar-tree-link", ["height"]],
    [".app-drawer .app-sidebar-tree-toggle", ["height"]],
    [".app-drawer .app-sidebar-tree-new", ["width", "height"]],
    [".app-drawer .app-sidebar-tree-menu > .reports-menu-compact", ["width", "height"]],
    [".app-drawer .app-sidebar-slot :is(.reports-nav-link, .reports-nav-new)", ["min-height", "height"]],
    [".app-drawer .app-sidebar-slot .reports-nav-menu > button", ["width", "height"]],
    [".app-drawer .app-sidebar-timer .ui-timer", ["min-height"]],
    [".app-drawer .app-sidebar-timer :is(.ui-timer-button, .time-topbar-more)", ["width", "height"]],
    [".app-drawer .app-sidebar-heading-action", ["width", "height"]]
  ];
  for (const [selector, properties] of targets) {
    for (const property of properties) expect({ selector, property, ok: px(rule(selector), property) >= 44 }).toEqual({ selector, property, ok: true });
  }
  // The timer chip shows its label in the drawer (a phone media rule hides it in the old header).
  expect(rule(".app-drawer .app-sidebar-timer .ui-timer-label")).toContain("display: block");
  // No drawer rule is left at 40 px.
  expect(css.split("\n").filter((line) => line.startsWith(".app-drawer") && /\b40px\b/.test(line))).toEqual([]);
});
