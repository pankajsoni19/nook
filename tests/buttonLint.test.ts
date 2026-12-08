import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { lintButtons, lintReport, type LintAllow, type LintButton } from "../scripts/buttonMetrics";

/**
 * C3: the button lint's rules on a synthetic page, as LINT_MEASURE would measure it: one button per
 * rule broken, a well-built text button and icon button that pass, and an allowlisted exception.
 */

const button = (patch: Partial<LintButton>): LintButton => ({
  selector: "button.secondary-button", label: "Save", text: true, width: 96, height: 40, scrollWidth: 70, clientWidth: 70, childClipped: false, lines: 1,
  lineHeight: 20, paddingTop: 10, paddingBottom: 10, paddingLeft: 13, paddingRight: 13, borderTop: 1, borderBottom: 1, ...patch
});

const page: LintButton[] = [
  button({ label: "Fine" }),
  button({ selector: "button.icon-button", label: "Close", text: false, width: 44, height: 44, paddingLeft: 0, paddingRight: 0 }),
  button({ selector: "button.overflowing", label: "A label far too long", scrollWidth: 140, clientWidth: 80 }),
  button({ selector: "button.clipped", label: "Ellipsis…", childClipped: true }),
  button({ selector: "button.wrapped", label: "Two lines", lines: 2, height: 60 }),
  button({ selector: "button.wrapped-height", label: "Measured by height", lines: null, height: 64 }),
  button({ selector: "button.tight", label: "Tight", paddingLeft: 6, paddingRight: 6 }),
  button({ selector: "button.narrow", label: "Go", width: 48 }),
  button({ selector: "button.small-target", label: "Tiny", text: false, width: 32, height: 32, paddingLeft: 0, paddingRight: 0 })
];

describe("button lint (C3)", () => {
  test("each rule flags its button, and only its button", () => {
    const at1280 = lintButtons("synthetic", 1280, page);
    const rulesOf = (selector: string) => at1280.filter((finding) => finding.selector === selector).map((finding) => finding.rule).sort();
    expect(rulesOf("button.secondary-button")).toEqual([]);
    expect(rulesOf("button.icon-button")).toEqual([]);
    expect(rulesOf("button.overflowing")).toEqual(["overflow"]);
    expect(rulesOf("button.clipped")).toEqual(["overflow"]);
    expect(rulesOf("button.wrapped")).toEqual(["wrap"]);
    expect(rulesOf("button.wrapped-height")).toEqual(["wrap"]);
    expect(rulesOf("button.tight")).toEqual(["padding"]);
    expect(rulesOf("button.narrow")).toEqual(["narrow"]);
    // Targets are a phone rule: none at 1280.
    expect(rulesOf("button.small-target")).toEqual([]);
  });

  test("at 390 targets under 44 px are flagged too", () => {
    const at390 = lintButtons("synthetic", 390, page);
    const targets = at390.filter((finding) => finding.rule === "target").map((finding) => finding.selector).sort();
    // The fine text button is 40 px tall: a phone target needs 44.
    expect(targets).toEqual(["button.clipped", "button.narrow", "button.overflowing", "button.secondary-button", "button.small-target", "button.tight"]);
  });

  test("the allowlist leaves out intentional exceptions by screen, selector, label, and rule", () => {
    const allowed = lintButtons("synthetic", 390, page, [
      { screen: "*", selector: "button.small-target", rule: "target", reason: "a dense toolbar" },
      { screen: "synthetic", selector: "button.narrow", label: "Go", rule: "*", reason: "a deliberate short label" },
      { screen: "other", selector: "button.tight", rule: "padding", reason: "another screen only" }
    ]);
    expect(allowed.some((finding) => finding.selector === "button.small-target")).toBe(false);
    expect(allowed.some((finding) => finding.selector === "button.narrow")).toBe(false);
    expect(allowed.some((finding) => finding.selector === "button.tight" && finding.rule === "padding")).toBe(true);
  });

  test("the report groups findings per screen and selector, with a total per rule", () => {
    const report = lintReport([...lintButtons("synthetic", 1280, page), ...lintButtons("synthetic", 390, page)]);
    expect(report).toContain("synthetic@1280");
    expect(report).toContain("synthetic@390");
    expect(report).toContain("  button.overflowing: overflow ×1");
    expect(report).toMatch(/findings: .*overflow \d+/);
    expect(lintReport([])).toContain("0 findings: none");
  });
});

describe("scripts/buttonLint.allow.json", () => {
  const allow = JSON.parse(readFileSync(new URL("../scripts/buttonLint.allow.json", import.meta.url), "utf8")) as LintAllow[];

  test("every entry names a screen, an exact tag.class selector, a known rule, and a reason; none repeats another", () => {
    const rules = new Set(["overflow", "wrap", "padding", "target", "narrow", "*"]);
    for (const entry of allow) {
      expect(entry.screen === "*" || /^[a-z][a-z0-9-]*$/.test(entry.screen), JSON.stringify(entry)).toBe(true);
      expect(entry.selector, JSON.stringify(entry)).toMatch(/^[a-z]+(\.[A-Za-z0-9_-]+)*$/);
      // Classes sorted, as LINT_MEASURE writes them, or the entry never matches.
      const classes = entry.selector.split(".").slice(1);
      expect(classes, entry.selector).toEqual([...classes].sort());
      expect(rules.has(entry.rule), JSON.stringify(entry)).toBe(true);
      expect(entry.reason.trim().length, JSON.stringify(entry)).toBeGreaterThan(20);
    }
    const keys = allow.map((entry) => `${entry.screen}|${entry.selector}|${entry.label ?? ""}|${entry.rule}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("no entry for every screen ('*') names only shared button classes: it would silence the rule for each use (D1710)", () => {
    const shared = new Set(["primary-button", "secondary-button", "danger-button", "action-button", "icon-button", "ui-small-button", "ghost-button", "active"]);
    const sharedOnly = (entry: LintAllow) => entry.screen === "*" && entry.selector.split(".").slice(1).every((name) => shared.has(name));
    expect(allow.filter(sharedOnly)).toEqual([]);
    // The check itself refuses the entry the review found, and a bare `button`.
    expect(sharedOnly({ screen: "*", selector: "button.secondary-button.ui-small-button", rule: "padding", reason: "x" })).toBe(true);
    expect(sharedOnly({ screen: "*", selector: "button", rule: "padding", reason: "x" })).toBe(true);
    expect(sharedOnly({ screen: "*", selector: "button.icon-button.note-comments-button", rule: "narrow", reason: "x" })).toBe(false);
    expect(sharedOnly({ screen: "today", selector: "button.secondary-button.ui-small-button", rule: "padding", reason: "x" })).toBe(false);
  });

  test("a fresh instance's side-padding findings (left sidebar rows, the timer chip, the compact button, Reports' New rows) are allowed for padding only, with a specific reason (D1706)", () => {
    const fresh: Array<[string, string, string]> = [
      ["notes", "button.app-sidebar-link.app-sidebar-search", "SearchCtrl+K"],
      ["settings", "button.app-sidebar-back.app-sidebar-link", "Back to apps"],
      ["about", "button.app-sidebar-account-button", "Account: Asha Admin"],
      ["tasks", "button.ui-timer", "Start timer"],
      ["today", "button.secondary-button.ui-small-button", "Start timer"],
      ["reports", "button.reports-nav-new", "New list"]
    ];
    for (const [screen, selector, label] of fresh) {
      expect(lintButtons(screen, 1280, [button({ selector, label, paddingLeft: 8, paddingRight: 10 })], allow), selector).toEqual([]);
      const entry = allow.find((item) => item.selector === selector && item.rule === "padding")!;
      expect(entry.reason).not.toContain("accepted as built");
      // Only the padding rule: the same button still fails when its label wraps.
      expect(lintButtons(screen, 1280, [button({ selector, label, lines: 2, height: 60 })], allow).map((finding) => finding.rule), selector).toEqual(["wrap"]);
    }
    // A seeded instance adds the Boards list's rows: two-line list items, allowed for wrap and padding only.
    const boardRow = button({ selector: "button.task-board-open", label: "Launch planLAP2 cards", paddingLeft: 10, paddingRight: 10, lines: 2, height: 56 });
    expect(lintButtons("tasks", 390, [boardRow], allow)).toEqual([]);
    expect(lintButtons("tasks", 390, [{ ...boardRow, scrollWidth: 400, clientWidth: 300 }], allow).map((finding) => finding.rule)).toEqual(["overflow"]);
    // D1710: the shared compact button is allowed as Today's Start timer on Home and Today only.
    const compact = (label: string) => button({ selector: "button.secondary-button.ui-small-button", label, paddingLeft: 10, paddingRight: 10 });
    expect(lintButtons("home", 390, [compact("Start timer")], allow).map((finding) => finding.rule)).toEqual(["target"]);
    expect(lintButtons("today", 1280, [compact("Add goal")], allow).map((finding) => finding.rule)).toEqual(["padding"]);
    expect(lintButtons("goals", 1280, [compact("Start timer")], allow).map((finding) => finding.rule)).toEqual(["padding"]);
    // Reports' New rows are allowed on Reports only.
    expect(lintButtons("notes", 1280, [button({ selector: "button.reports-nav-new", label: "New list", paddingRight: 8 })], allow).map((finding) => finding.rule)).toEqual(["padding"]);
  });
});
