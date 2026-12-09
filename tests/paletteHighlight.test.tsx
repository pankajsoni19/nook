import { expect, test } from "bun:test";
import "../src/workspaceModules";
import { installDom, render } from "./support/dom";
import { buildNavTree } from "../src/shell/navModel";
import { paletteEntries } from "../src/shell/paletteModel";
import { paletteResultRenderers, resultGroups, shownApps } from "../src/shell/paletteSearch";
import { PALETTE_SEARCH_DEBOUNCE_MS } from "../src/shell/usePaletteSearch";
import type { SearchSection } from "../shared/workspaceSearch";

/**
 * ⌘K's result rows mark the matched words of a hit's preview as the search pages do (the hit's
 * segments drawn as text, each hit in a <mark>), for every built-in scope whose hits carry segments
 * (notes, files, whiteboards, collection rows). The row's plain hint is unchanged.
 */
installDom("http://nook.test/notes");
const { act } = await import("react");
const { CommandPalette } = await import("../src/shell/CommandPalette");
const features = { vault: true, agents: true, reports: true, time: true, crm: true, bookings: true };
const ref = (kind: string, id: string, title: string, href: string) => ({ ref: { kind, id, title, href } });
const marked = [{ text: "We agreed to ", hit: false }, { text: "review", hit: true }, { text: " <b>the</b> list", hit: false }];
const sections: SearchSection[] = [
  { scope: "notes", label: "Notes", truncated: false, results: [{ id: "n1", title: [{ text: "Launch checklist", hit: false }], snippet: marked, is_owner: 0, owner_name: "Ada", source: "draft", ...ref("note", "n1", "Launch checklist", "/notes/launch-checklist-1a2b3c4d5e") }] },
  { scope: "files", label: "Files", truncated: false, results: [
    { id: "f1", name: "meeting-notes.md", title: [], snippet: marked, is_owner: 1, ...ref("document", "f1", "meeting-notes.md", "/files/meeting-notes-md-1a2b3c4d5e") },
    { id: "f2", name: "review.txt", title: [{ text: "review", hit: true }], snippet: [{ text: "no word here", hit: false }], is_owner: 0, owner_name: "Bo", ...ref("document", "f2", "review.txt", "/files/review-txt-1a2b3c4d5e") }
  ] },
  { scope: "whiteboards", label: "Whiteboards", truncated: false, results: [{ id: "w1", name: "Plan", title: [], snippet: marked, is_owner: 1, ...ref("whiteboard", "w1", "Plan", "/whiteboards/plan-1a2b3c4d5e") }] },
  { scope: "collections", label: "Collections", truncated: false, results: [{ kind: "row", collectionName: "Vendors", snippet: marked, ...ref("row", "r1", "Acme", "/collections/vendors-1a2b3c4d5e/r1") }] },
  { scope: "cards", label: "Tasks", truncated: false, results: [{ id: "c1", key: "LAP-1", board_name: "Launch plan", column_name: "To do", ...ref("card", "c1", "Review the kit", "/tasks/LAP-1") }] }
];
const tree = buildNavTree({ disabledModules: [], features, role: "member", active: "notes" });

test("resultGroups: hits with a marked snippet carry its segments after the plain parts; others only the plain hint", () => {
  const entries = resultGroups(sections, paletteResultRenderers(), shownApps(tree)).flatMap((group) => group.entries);
  const byLabel = Object.fromEntries(entries.map((entry) => [entry.label, entry]));
  expect(byLabel["Launch checklist"]!.hint).toBe("Draft · by Ada · We agreed to review <b>the</b> list");
  expect(byLabel["Launch checklist"]!.hintSegments).toEqual([{ text: "Draft · by Ada · ", hit: false }, ...marked]);
  expect(byLabel["meeting-notes.md"]!.hintSegments).toEqual(marked);
  expect(byLabel["Plan"]!.hintSegments).toEqual(marked);
  expect(byLabel["Acme"]!.hintSegments).toEqual([{ text: "Vendors · ", hit: false }, ...marked]);
  // A name-only match (no word marked in its text) and a card have the plain hint alone.
  expect(byLabel["review.txt"]!.hint).toBe("by Bo · no word here");
  expect(byLabel["review.txt"]!.hintSegments).toBeUndefined();
  expect(byLabel["Review the kit"]!.hintSegments).toBeUndefined();
  // Malformed segments are dropped, never drawn.
  const odd = resultGroups([{ scope: "files", label: "Files", truncated: false, results: [{ id: "f3", snippet: [{ text: "ok ", hit: false }, { html: "<img>" }, { text: "word", hit: true }], is_owner: 1, ...ref("document", "f3", "odd.txt", "/files/odd-txt-1a2b3c4d5e") }] }], paletteResultRenderers(), shownApps(tree));
  expect(odd[0]!.entries[0]!.hintSegments).toEqual([{ text: "ok ", hit: false }, { text: "word", hit: true }]);
});

test("the palette row draws the marked word in a <mark> inside the one-line hint, as text (never HTML)", async () => {
  const renderers = paletteResultRenderers();
  const apps = shownApps(tree);
  await render(<CommandPalette entries={paletteEntries({ tree, searchNotes: true })} searchNotes search={{ run: () => Promise.resolve(sections), groups: (found) => resultGroups(found, renderers, apps) }} onRun={() => undefined} onClose={() => undefined} />);
  const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "review");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, PALETTE_SEARCH_DEBOUNCE_MS + 60)); });
  const row = [...document.querySelectorAll(".palette-option")].find((option) => option.textContent?.includes("meeting-notes.md"))!;
  const hint = row.querySelector(".palette-option-hint")!;
  expect(hint.textContent).toBe("We agreed to review <b>the</b> list");
  expect([...hint.querySelectorAll("mark")].map((node) => node.textContent)).toEqual(["review"]);
  expect(hint.querySelector("b")).toBeNull();
  // Still the one hint element per row (same truncation and row layout).
  expect(row.querySelectorAll(".palette-option-hint")).toHaveLength(1);
  const plain = [...document.querySelectorAll(".palette-option")].find((option) => option.textContent?.includes("review.txt"))!;
  expect(plain.querySelector(".palette-option-hint")!.innerHTML).toBe("by Bo · no word here");
});
