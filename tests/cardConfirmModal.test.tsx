import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { useRef, useState } from "react";
import { installDom, render } from "./support/dom";

/**
 * A confirm over an open card ("Discard changes?", Delete comment, Move to the Bin) is modal: its
 * scrim sits above the card and under the confirm, so the card behind is dimmed and takes no taps;
 * Cancel puts the cursor back in the description editor.
 */
installDom("http://nook.test/tasks/LAP");
const { act } = await import("react");
const { useFocusBackAfter } = await import("../src/tasks/CardDialog");

const css = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
const zIndex = (source: string, selector: string) => {
  const rule = source.split("\n").find((line) => line.startsWith(`${selector} {`) || line.startsWith(`${selector},`));
  const match = rule?.match(/z-index:\s*(\d+)/);
  return match ? Number(match[1]) : null;
};

test("a confirm's scrim over a card sits between the card and the confirm", () => {
  const tasks = css("tasks/tasks.css");
  const files = css("files/files.css");
  const card = zIndex(tasks, ".task-card-dialog");
  const dialog = zIndex(files, ".file-dialog");
  const pageScrim = zIndex(css("styles.css"), ".panel-scrim");
  // The plain scrim (30) is under the card (35): that is why the card stayed clickable behind the confirm.
  expect(pageScrim!).toBeLessThan(card!);
  const rule = tasks.split("\n").find((line) => line.startsWith(".task-card-dialog ~ .file-dialog-scrim"));
  expect(rule).toBeDefined();
  // Both the card's own confirms (siblings of the card) and a sheet the board opens over it (Move to…).
  expect(rule).toContain(".task-card-dialog-host:has(> .task-card-dialog) ~ .file-dialog-scrim");
  const lifted = Number(rule!.match(/z-index:\s*(\d+)/)![1]);
  expect(lifted).toBeGreaterThan(card!);
  expect(lifted).toBeLessThan(dialog!);
  // The app's confirm layer keeps its own, higher scrim: the rule matches siblings only, not their children.
  expect(css("ui/ui.css")).toContain(".app-confirm-layer > :is(.panel-scrim, .file-dialog) { z-index: 80; }");
});

test("the confirm's scrim is rendered as a sibling after the card, so the rule reaches it", async () => {
  const { ConfirmDialog } = await import("../src/files/Dialog");
  const view = await render(<div className="task-card-dialog-host">
    <button className="panel-scrim task-card-scrim" aria-label="Close card" />
    <section className="task-card-dialog task-card-modal" role="dialog" aria-modal="true" aria-label="Card" />
    <ConfirmDialog title="Discard changes?" message="Your changes to the description have not been saved." confirmLabel="Discard" danger onConfirm={() => undefined} onCancel={() => undefined} />
  </div>);
  const scrim = view.container.querySelector(".file-dialog-scrim")!;
  expect(scrim.matches(".task-card-dialog ~ .file-dialog-scrim")).toBe(true);
});

test("Cancel on a confirm over the card puts focus back in the description editor", async () => {
  function Card() {
    const [asking, setAsking] = useState(false);
    const editor = useRef<HTMLDivElement>(null);
    useFocusBackAfter(asking, () => editor.current);
    return <>
      <div ref={editor} contentEditable suppressContentEditableWarning tabIndex={0} aria-label="Card description">text</div>
      <button onClick={() => setAsking(true)}>Close card</button>
      {asking && <button onClick={() => setAsking(false)} autoFocus>Cancel</button>}
    </>;
  }
  const view = await render(<Card />);
  await view.click(view.button("Close card")!);
  expect(document.activeElement?.textContent).toBe("Cancel");
  await view.click(view.button("Cancel")!);
  await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null))); });
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Card description");
});
