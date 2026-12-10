import { expect, test } from "bun:test";
import { installDom, render } from "./support/dom";

/**
 * D1752: the search page when a search was stopped or refused (QA on the released build): the error
 * shows alone, never above "No notes here / Try another search."; on the Files facet the notes search
 * and the file search refused alike show one banner, not two identical ones.
 */
installDom("http://nook.test/notes");
const { searchErrorTexts, notesEmptyShown } = await import("../src/notes/NotesApp");

const paused = "Your last search took too long, so search is paused for you for about 18 seconds. Try more specific words.";
const failed = (error: string) => ({ status: "error", error });
const ready = { status: "ready", error: "" };

test("the same error from the notes search and the open facet shows once; different ones both show", () => {
  expect(searchErrorTexts([failed(paused), null, failed(paused)])).toEqual([paused]);
  expect(searchErrorTexts([failed(paused), failed(paused), null])).toEqual([paused]);
  expect(searchErrorTexts([failed("Notes could not be searched."), null, failed(paused)])).toEqual(["Notes could not be searched.", paused]);
  expect(searchErrorTexts([ready, null, failed(paused)])).toEqual([paused]);
  expect(searchErrorTexts([failed(paused), null, null])).toEqual([paused]);
  expect(searchErrorTexts([ready, null, null])).toEqual([]);
});

test("\"No notes here\" never shows under a failed search; it still shows with no search or a search that found nothing", () => {
  expect(notesEmptyShown(0, "a a", "error")).toBe(false);
  expect(notesEmptyShown(0, "a a", "ready")).toBe(true);
  expect(notesEmptyShown(0, "a a", "loading")).toBe(true);
  expect(notesEmptyShown(0, "", "idle")).toBe(true);
  expect(notesEmptyShown(2, "a a", "error")).toBe(false);
});

test("the page renders the banners from those rules: one alert for two identical errors", async () => {
  const Banners = ({ texts }: { texts: string[] }) => <div className="note-list">{texts.map((text) => <p key={text} className="search-error" role="alert">{text}</p>)}</div>;
  await render(<Banners texts={searchErrorTexts([failed(paused), null, failed(paused)])} />);
  expect([...document.querySelectorAll(".search-error")].map((node) => node.textContent)).toEqual([paused]);
  const source = await Bun.file(new URL("../src/notes/NotesApp.tsx", import.meta.url)).text();
  expect(source).toContain("searchErrorTexts([search, showingBoards ? boardSearch : null, showingFiles ? fileSearch : null])");
  expect(source).toContain("notesEmptyShown(visibleNotes.length, query, search.status) && <div className=\"empty-state\"><div><FilePlus2 /></div><h2>No notes here</h2>");
  // No other error line for the facets' searches.
  expect(source).not.toContain("{fileSearch.error}</p>");
  expect(source).not.toContain("{boardSearch.error}</p>");
});
