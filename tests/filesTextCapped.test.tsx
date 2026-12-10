import { expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import { fileTextCappedCopy, textOnlyHit } from "../src/files/fileActions";

/**
 * D1749: the Files page reads at most FILE_SEARCH_PAGES pages of text hits on its own (20 + 50 + 50).
 * When all of them were files that match by name, the "In file text" list stayed empty with nothing
 * said, as if no file held the word in its text. The search now reports that it stopped at its cap
 * (`capped`), the page says how many matches it checked, and "Check more matches" reads two more
 * pages per press up to the server's offset limit (1,000), after which the page says to add words.
 */
installDom("http://nook.test/files");
const { act } = await import("react");
const { ApiError } = await import("../src/api");
const { fileSearchPages, fileSearchMore, FILE_SEARCH_PAGES, FILE_SEARCH_MAX_OFFSET, FILE_SEARCH_MORE_PAGES } = await import("../src/search/FileSearchResults");
const { FilesApp } = await import("../src/files/FilesApp");
type Hit = import("../src/search/FileSearchResults").FileSearchHit;

const stamp = "2026-12-01T00:00:00Z";
const hit = (name: string, inText = true): Hit => ({
  id: `id-${name}`, name, folder_id: "f1", mime_type: "text/plain", size_bytes: 10, owner_name: "Ada Admin", is_owner: 1, updated_at: stamp,
  title: [{ text: name, hit: false }], snippet: inText ? [{ text: "we will ", hit: false }, { text: "review", hit: true }] : [{ text: "start", hit: false }]
});
const counts = (found: Hit) => textOnlyHit(found, "review");
const named = (count: number, inText = true) => Array.from({ length: count }, (_, index) => hit(`review-${String(index).padStart(4, "0")}.txt`, inText));
const many = named(400);
const serve = (ranked: Hit[], asked: number[] = []) => async (limit: number, offset: number) => {
  asked.push(offset);
  return { results: ranked.slice(offset, offset + limit), truncated: ranked.length > offset + limit };
};

test("capped: only when the last allowed page still had more and too few hits counted", async () => {
  const capped = await fileSearchPages(serve(many), counts, undefined, { delayMs: 0 });
  expect(capped.results).toHaveLength(120);
  expect(capped).toMatchObject({ truncated: true, capped: true, canMore: true });
  // The text-only files are found within the pages: not capped.
  const found = await fileSearchPages(serve([...many.slice(0, 60), ...Array.from({ length: 20 }, (_, index) => hit(`notes-${index}.md`)), ...many.slice(60)]), counts, undefined, { delayMs: 0 });
  expect(found).toMatchObject({ capped: false, canMore: false });
  // The hits ran out before the cap, or exactly at it: not capped (nothing more to look at).
  expect((await fileSearchPages(serve(many.slice(0, 100)), counts, undefined, { delayMs: 0 })).capped).toBe(false);
  expect((await fileSearchPages(serve(many.slice(0, 120)), counts, undefined, { delayMs: 0 })).capped).toBe(false);
  // Without a count (the search page's Files facet) one page, never capped.
  expect((await fileSearchPages(serve(many))).capped).toBe(false);
  expect(FILE_SEARCH_PAGES).toBe(3);
});

test("Check more matches reads two pages of 50 from where the search stopped, and finds the text-only files further down", async () => {
  const ranked = [...many.slice(0, 180), hit("meeting-notes.md"), hit("budget.csv"), ...many.slice(180)];
  const first = await fileSearchPages(serve(ranked), counts, undefined, { delayMs: 0 });
  const asked: number[] = [];
  const more = await fileSearchMore(serve(ranked, asked), first, counts, undefined, { delayMs: 0 });
  expect(asked).toEqual([120, 170]);
  expect(more.results).toHaveLength(220);
  expect(more.results.filter(counts).map((found) => found.name)).toEqual(["meeting-notes.md", "budget.csv"]);
  // Still fewer than 20 text-only files and more on the server: it may go on.
  expect(more).toMatchObject({ capped: true, canMore: true });
  expect(FILE_SEARCH_MORE_PAGES).toBe(2);
});

test("Check more matches stops at the server's offset limit, and a failed first page throws while a later one keeps what was read", async () => {
  const deep = named(2_000);
  let state = await fileSearchPages(serve(deep), counts, undefined, { delayMs: 0 });
  const asked: number[] = [];
  while (state.canMore) state = await fileSearchMore(serve(deep, asked), state, counts, undefined, { delayMs: 0 });
  expect(Math.max(...asked)).toBeLessThanOrEqual(FILE_SEARCH_MAX_OFFSET);
  expect(state).toMatchObject({ capped: true, canMore: false });
  expect(state.results.length).toBe(1_020);
  // The server's limit and the client's agree.
  const routes = await Bun.file(new URL("../server/searchRoutes.ts", import.meta.url)).text();
  expect(routes).toContain(`export const MAX_FILES_OFFSET = ${FILE_SEARCH_MAX_OFFSET.toLocaleString("en").replace(",", "_")};`);
  // Failures.
  const start = await fileSearchPages(serve(many), counts, undefined, { delayMs: 0 });
  await expect(fileSearchMore(async () => { throw new ApiError("Too many searches", 429); }, start, counts, undefined, { delayMs: 0 })).rejects.toThrow("Too many searches");
  let calls = 0;
  const partial = await fileSearchMore(async (limit, offset) => {
    calls += 1;
    if (calls > 1) throw new ApiError("Too many searches", 429);
    return serve(many)(limit, offset);
  }, start, counts, undefined, { delayMs: 0 });
  expect(partial).toMatchObject({ capped: true, canMore: true });
  expect(partial.results).toHaveLength(170);
});

test("the words say how many matches were checked, and to add words once it may not look further", () => {
  expect(fileTextCappedCopy(120, true)).toBe("Checked the best 120 matches: all match by file name.");
  expect(fileTextCappedCopy(1050)).toBe("Checked the best 1050 matches: all match by file name. Add words to find files that match in their text.");
});

// ---- The page ----

const doc = (name: string) => ({ id: `id-${name}`, name, folder_id: "f1", owner_id: "u1", owner_name: "Ada Admin", is_owner: 1, mime_type: "text/plain", preview_kind: "text", size_bytes: 10,
  visibility: "private", sharing_override: 0, created_at: stamp, updated_at: stamp, deleted_at: null });
const folders = [{ id: "f1", name: "Default", parent_id: null, is_default: 1, is_owner: 1, owner_name: "Ada Admin", created_at: stamp, updated_at: stamp }];
const props = { userId: "u1", displayName: "Ada Admin", navigate: () => undefined, flash: () => undefined, onHome: () => undefined, onSettings: () => undefined, onSignOut: () => undefined };

async function typeFilter(view: Awaited<ReturnType<typeof render>>, text: string) {
  const input = await view.waitFor(() => document.querySelector<HTMLInputElement>('input[aria-label="Filter files by name"]'));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const textOf = () => document.querySelector("#file-list")?.textContent ?? "";
const routesFor = (ranked: Hit[]) => Object.fromEntries([[`GET /search?q=review&scope=files&limit=20`, 0, 20] as const, ...[20, 70, 120, 170, 220, 270].map((offset) => [`GET /search?q=review&scope=files&limit=50&offset=${offset}`, offset, 50] as const)]
  .map(([path, offset, limit]) => [path, () => ({ results: ranked.slice(offset, offset + limit), truncated: ranked.length > offset + limit })]));
const moreButton = () => [...document.querySelectorAll<HTMLButtonElement>(".file-text-more button")].find((button) => button.textContent === "Check more matches");

test("with name matches listed, the page says the search stopped at its cap, and Check more matches lists the text-only files further down", async () => {
  const ranked = [...many.slice(0, 180), hit("meeting-notes.md"), ...many.slice(180)];
  const api = mockApi({ "GET /folders?include=system": () => ({ folders }), "GET /files": () => ({ documents: [...many.map((found) => doc(found.name)), doc("budget.csv")] }), ...routesFor(ranked) });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  await typeFilter(view, "review");
  const status = await view.waitFor(() => document.querySelector(".file-text-capped [role=status]"), 5000);
  expect(status.textContent).toBe(fileTextCappedCopy(120, true));
  expect(document.querySelector('[aria-label="Files whose text matches"]')).toBeNull();
  expect(api.calls.filter((call) => call.path.startsWith("/search"))).toHaveLength(3);
  await act(async () => { moreButton()!.click(); });
  const list = await view.waitFor(() => document.querySelector('[aria-label="Files whose text matches"]'), 5000);
  expect([...list.querySelectorAll(".search-result-title")].map((node) => node.textContent)).toEqual(["meeting-notes.md"]);
  expect(api.calls.filter((call) => call.path.startsWith("/search")).map((call) => call.path.split("offset=")[1] ?? "0")).toEqual(["0", "20", "70", "120", "170"]);
  // One text-only file among 220: still capped, the button stays under the list.
  expect(moreButton()).toBeTruthy();
});

test("with no name match here, \"No matches\" no longer claims that no file text matches when the search stopped at its cap", async () => {
  // The best hits match by name only (no marked text) and none of them is in this list.
  mockApi({ "GET /folders?include=system": () => ({ folders }), "GET /files": () => ({ documents: [doc("budget.csv")] }), ...routesFor(named(400, false)) });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  await typeFilter(view, "review");
  await view.waitFor(() => textOf().includes("No matches"), 5000);
  expect(textOf()).toContain(`No file names here match “review”. ${fileTextCappedCopy(120, true)}`);
  expect(textOf()).not.toContain("No file names or file text here match");
  expect(moreButton()).toBeTruthy();
});
