import { expect, test } from "bun:test";

/**
 * My tasks, the grouped list and the calendar list cut a long card title with "…". The rule was on the
 * row title's LAST child, which on an archived card is its Archived chip, so the title lost the rule and
 * pushed the row wider than its button. The rule now names the title itself.
 */
const css = await Bun.file(new URL("../src/tasks/boardViews.css", import.meta.url)).text();
const sources = await Promise.all(["BoardGroupedList.tsx", "BoardCalendar.tsx", "home/QueryResults.tsx"].map((path) => Bun.file(new URL(`../src/tasks/${path}`, import.meta.url)).text()));

test("the title, not the last child, ends in an ellipsis; the Archived chip keeps its size", () => {
  expect(css).not.toMatch(/\.task-(?:group|cal-row)-title > span:last-child/);
  for (const row of [".task-group-title", ".task-cal-row-title"]) {
    const line = css.split("\n").find((entry) => entry.startsWith(`${row} > .task-row-title-text {`));
    expect(line).toContain("text-overflow: ellipsis");
    expect(line).toContain("min-width: 0");
    expect(css).toContain(`${row} > .task-archived-chip { flex: none; }`);
  }
  for (const source of sources) expect(source).toContain('<span className="task-row-title-text">{card.title}</span>{card.archived_at && <ArchivedChip');
});
