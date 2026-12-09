import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The card dialog is a right-hand drawer on desktop (operator QA 0.9.2): fixed to the right edge,
// the full viewport height, wider from 1100 and 1280 px, with the fields in their own scrolling
// column from 1100 px and a comment box that sticks to the bottom; full screen on phones; never
// transformed at rest (fixed popups inside place against the viewport).

const css = readFileSync(new URL("../src/tasks/tasks.css", import.meta.url), "utf8");
const block = (query: string) => {
  const start = css.indexOf(`@media (${query}) {\n  .task-card-modal`);
  expect(start, query).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("\n}", start));
};

test("from 761 px the card is a full-height drawer on the right that slides in without a resting transform", () => {
  const drawer = block("min-width: 761px");
  const modal = drawer.slice(drawer.indexOf(".task-card-modal {"), drawer.indexOf("}", drawer.indexOf(".task-card-modal {")));
  expect(modal).toContain("inset-block: 0; right: 0; left: auto; margin: 0;");
  expect(modal).toContain("width: min(880px, 94vw); height: auto; max-height: none;");
  expect(modal).toContain("border-radius: 0;");
  // The slide animates `translate` for 180 ms only; no fill mode keeps it after the animation.
  expect(modal).toContain("animation: task-drawer-in 180ms ");
  expect(modal).not.toMatch(/forwards|both/);
  expect(css).toContain("@keyframes task-drawer-in { from { translate: 100% 0; } }");
  expect(drawer).toContain(".task-card-scrim { animation: task-scrim-in 180ms ease-out; }");
  // Reduced motion: no slide, no fade.
  expect(css).toContain("@media (min-width: 761px) and (prefers-reduced-motion: reduce) {\n  .task-card-modal, .task-card-scrim { animation: none; }\n}");
  // The comment box sticks to the bottom of the scroll, with the thread scrolling above it.
  expect(drawer).toContain(".task-card-modal .task-comment-composer { position: sticky; bottom: 0;");
  // Popups inside place against the viewport: no transform on the dialog, no container queries.
  expect(/\.task-card-(dialog|modal)[^{]*\{[^}]*transform/.test(css)).toBe(false);
  expect(css).not.toContain("@container");
  // The composer keeps the centred modal: the drawer rules name .task-card-modal only.
  expect(drawer).not.toContain(".task-composer");
  // Phones keep the full-screen dialog.
  expect(css).toContain(".task-card-dialog { inset: 0; margin: 0; width: 100vw; max-height: none; height: 100dvh;");
});

test("from 1100 px the drawer splits into a fields column and a content column that scroll on their own", () => {
  // 1100–1279 px: min(1080px, 94vw), fields 44% / content 56%; the fields stack full width.
  const wide = block("min-width: 1100px");
  expect(wide).toContain(".task-card-modal { width: min(1080px, 94vw); }");
  expect(wide).toContain("overflow: hidden; padding: 0; grid-template-columns: minmax(0, 44fr) minmax(0, 56fr); grid-template-rows: minmax(0, 1fr); align-items: stretch;");
  expect(wide).toContain("grid-row: 1; overflow-y: auto; overscroll-behavior: contain; }");
  expect(wide).toContain(".task-card-modal .task-card-side { grid-column: 1;");
  expect(wide).toContain(".task-card-modal .task-card-main { grid-column: 2;");
  expect(wide).toContain(".task-card-modal .task-card-side .task-card-details { grid-template-columns: minmax(0, 1fr); gap: 16px; }");
  // From 1280 px: min(1240px, 92vw), 48% / 52%, so the fields column is 520 px or wider and pairs Due and Assignees.
  const wider = block("min-width: 1280px");
  expect(wider).toContain(".task-card-modal { width: min(1240px, 92vw); }");
  expect(wider).toContain("grid-template-columns: minmax(0, 48fr) minmax(0, 52fr)");
  expect(wider).toContain(".task-card-modal .task-card-side .task-card-details { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
  expect(css).toContain("@media (min-width: 1370px) {\n  .task-card-modal .task-card-side .task-flag-picker { flex-wrap: nowrap; }\n}");
});

test("phones: the board header and the sprint bar use the 16 px gutter of the filter row (QA 0.9.2)", () => {
  expect(css).toContain("  .task-board-header { padding: 8px 16px 4px; gap: 4px; }\n  .task-board-header .task-back { margin-left: -8px; }");
  expect(css).toContain("  .task-sprint-bar { padding: 0 16px 6px; gap: 6px 8px; }");
});

test("phone touch targets: New tag, Manage tags…, Add time, and Remove time are at least 44 px tall (QA 0.9.2)", () => {
  const base = css.indexOf(".task-add-time { justify-self: start; min-height: 32px;");
  const phone = css.indexOf("@media (max-width: 760px) {\n  .task-add-time, .task-due-editor .task-small-button { min-height: 44px; }\n}");
  expect(base).toBeGreaterThanOrEqual(0);
  // After the base rule, so it wins the cascade at the same specificity.
  expect(phone).toBeGreaterThan(base);
});

test("on phones the card header gives the actions the top row, then the key · column line and the title the full width (D1737)", () => {
  const start = css.indexOf("@media (max-width: 760px) {\n  .task-card-view-header");
  expect(start).toBeGreaterThanOrEqual(0);
  const phone = css.slice(start, css.indexOf("\n}", start));
  expect(phone).toContain(".task-card-view-header { flex-wrap: wrap; align-items: center; justify-content: flex-end;");
  expect(phone).toContain(".task-card-view-header .task-card-dialog-heading { display: contents; }");
  // Everything in the heading takes a full row under the actions, the eyebrow too (D1737: beside six
  // icons it had 104 px, "LAP-6 · WAITIN / FOR…" cut mid-letter, the column gone with a 10-letter code).
  expect(phone).toContain(".task-card-view-header .task-card-dialog-heading > * { order: 1; flex: 1 0 100%; min-width: 0; }");
  expect(phone).toContain("> .task-card-eyebrow { order: 1; flex: 1 0 100%; display: flex;");
  // D1729: the key comes first and never shrinks; the column name after it wraps at a word onto a
  // second line (never cut mid-word on the first, "IN TO D…LAP-1"), and only a longer one ends in "…".
  expect(phone).toContain(".task-card-view-header .task-card-key-eyebrow { flex: none; order: 0; }");
  expect(phone).toContain(".task-card-eyebrow-sep { flex: none; order: 1; white-space: pre; }");
  expect(phone).toContain(".task-card-eyebrow-text { order: 2; min-width: 0; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; white-space: normal;");
  expect(phone).not.toContain("text-overflow: ellipsis");
  // "In" is left out beside the key ("LAP-1 · TO DO"); a name already starting with "In" is shown as it is.
  expect(phone).toContain(".task-card-eyebrow-in { display: none; }");
  const dialog = readFileSync(new URL("../src/tasks/CardDialog.tsx", import.meta.url), "utf8");
  expect(dialog).toContain('<header className="task-card-dialog-header task-card-view-header">');
  expect(dialog).toContain('<span className="task-card-eyebrow-text">');
  // The separator is its own element, so the column name's text ends with the name.
  expect(dialog).toContain('{card?.key && <span className="task-card-eyebrow-sep"> · </span>}');
  expect(dialog).not.toContain('{card?.key && " · "}');
});

test("the move-to-board heading wraps so \"to another board\" stays readable after a long title", () => {
  expect(css).toContain(".task-move-board-sheet .file-dialog-header h2 { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 3; white-space: normal;");
  const sheet = readFileSync(new URL("../src/tasks/MoveCardSheet.tsx", import.meta.url), "utf8");
  expect(sheet).toContain('variant="sheet" busy={busy} className="task-move-board-sheet">');
});

/**
 * The style rules of a stylesheet, at any @media depth: each selector of a rule (whitespace
 * normalised), its declarations by property, and the at-rules around it. Comments are dropped, so
 * formatting, order and grouping do not matter to the tests that read it.
 */
type CssRule = { selectors: string[]; declarations: Map<string, string>; within: string[] };
function cssRules(stylesheet: string) {
  const text = stylesheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const within: string[] = [];
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at];
    if (char === "{") {
      const head = text.slice(start, at).trim().replace(/\s+/g, " ");
      const end = text.indexOf("}", at);
      const inner = text.slice(at + 1, end);
      if (head.startsWith("@") || inner.includes("{")) { within.push(head); start = at + 1; continue; }
      const declarations = new Map<string, string>();
      for (const part of inner.split(";")) {
        const colon = part.indexOf(":");
        if (colon > 0) declarations.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim());
      }
      rules.push({ selectors: head.split(",").map((selector) => selector.trim()), declarations, within: [...within] });
      at = end;
      start = end + 1;
    } else if (char === "}") {
      within.pop();
      start = at + 1;
    }
  }
  return rules;
}

test("comment avatars stay under the sticky comment composer: only avatar stacks are lifted, inside their own stacking context (D1705)", () => {
  const rules = cssRules(css);
  const zIndex = (rule: CssRule) => rule.declarations.has("z-index") ? Number(rule.declarations.get("z-index")) : null;
  // The composer sticks to the bottom of the drawer from 761 px and stacks above the thread.
  const composer = rules.filter((rule) => rule.selectors.includes(".task-card-modal .task-comment-composer") && rule.within.some((at) => at.includes("min-width: 761px")));
  expect(composer.some((rule) => rule.declarations.get("position") === "sticky")).toBe(true);
  expect(composer.some((rule) => (zIndex(rule) ?? 0) >= 1)).toBe(true);
  // An avatar stack is its own stacking context: its lifted avatars cannot reach the composer...
  expect(rules.some((rule) => rule.selectors.includes(".task-card-people") && rule.declarations.get("isolation") === "isolate")).toBe(true);
  // ...and inside it earlier avatars overlap later ones.
  const stackZ = (n: number) => rules.filter((rule) => rule.selectors.includes(`.task-card-people > .task-avatar:nth-child(${n})`)).map(zIndex).find((z) => z !== null) ?? null;
  expect(stackZ(1)).toBeGreaterThan(stackZ(2)!);
  expect(stackZ(2)).toBeGreaterThan(stackZ(3)!);
  // No other rule gives an avatar or a comment a z-index: a comment's avatar is the first child of
  // its header, so an unscoped `.task-avatar:nth-child(1)` put it at z-index 3, over the composer.
  const lifted = rules.filter((rule) => zIndex(rule) !== null).flatMap((rule) => rule.selectors)
    .filter((selector) => /task-avatar|task-comment(?!-composer)/.test(selector));
  for (const selector of lifted) expect(selector).toMatch(/^\.task-card-people\b/);
  expect(lifted.length).toBeGreaterThan(0);
  const dialog = readFileSync(new URL("../src/tasks/CardDialog.tsx", import.meta.url), "utf8");
  expect(dialog).toContain('<Avatar className="task-avatar task-comment-avatar"');
  expect(dialog).not.toMatch(/task-card-people[^\n]*task-comment-avatar/);
});

test("the Boards page's one-line summary uses the room up to New board (D1732)", () => {
  // The last word on `.tasks-intro p` outside @media lifts the original 560 px cap; a full line still ends in "…".
  const rules = cssRules(css).filter((rule) => rule.selectors.includes(".tasks-intro p") && rule.within.length === 0);
  const maxWidth = rules.map((rule) => rule.declarations.get("max-width")).filter(Boolean);
  expect(maxWidth.at(-1)).toBe("none");
  expect(rules.at(-1)!.declarations.get("text-overflow")).toBe("ellipsis");
});
