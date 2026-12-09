import { expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import { textOnlyHit } from "../src/files/fileActions";

/**
 * D1727: the Files page's "In file text" list. With 40 files called review-upload-NN.txt that also
 * hold the word, the first 20 hits were all files the name filter already showed, so the files that
 * hold "review" only in their text (meeting-notes.md, budget.csv) were never listed. The search now
 * reads later pages until 20 hits match in their text alone.
 */
installDom("http://nook.test/files");
const { fileSearchPages, useFileSearch, FileSearchResults, FILE_SEARCH_PAGES } = await import("../src/search/FileSearchResults");
type Hit = import("../src/search/FileSearchResults").FileSearchHit;

const stamp = "2026-12-01T00:00:00Z";
const hit = (name: string, inText: boolean): Hit => ({
  id: `id-${name}`, name, folder_id: "f1", mime_type: "text/plain", size_bytes: 10, owner_name: "Ada Admin", is_owner: 1, updated_at: stamp,
  title: name.includes("review") ? [{ text: name.slice(0, 0), hit: false }, { text: "review", hit: true }, { text: name.slice(6), hit: false }] : [{ text: name, hit: false }],
  snippet: inText ? [{ text: "We agreed to ", hit: false }, { text: "review", hit: true }, { text: " it", hit: false }] : [{ text: "start", hit: false }]
});
const named = Array.from({ length: 40 }, (_, index) => hit(`review-upload-${String(index + 1).padStart(2, "0")}.txt`, true));
const ranked = [...named, hit("meeting-notes.md", true), hit("budget.csv", true)];
const server = (limit: number, offset: number) => ({ results: ranked.slice(offset, offset + limit), truncated: ranked.length > offset + limit });

test("a hit counts as text-only when its text matched and the name filter does not match it", () => {
  expect(textOnlyHit(hit("meeting-notes.md", true), "review")).toBe(true);
  expect(textOnlyHit(hit("review-upload-01.txt", true), "review")).toBe(false);
  expect(textOnlyHit(hit("meeting-notes.md", false), "review")).toBe(false);
  // The name filter also matches the owner's name, as the list does.
  expect(textOnlyHit(hit("meeting-notes.md", true), "ada")).toBe(false);
});

test("later pages are read until 20 text-only hits, at most three requests; without a count, one page", async () => {
  const asked: Array<[number, number]> = [];
  const fetchPage = async (limit: number, offset: number) => { asked.push([limit, offset]); return server(limit, offset); };
  const paged = await fileSearchPages(fetchPage, (found) => textOnlyHit(found, "review"), undefined, { delayMs: 0 });
  expect(asked).toEqual([[20, 0], [50, 20]]);
  expect(paged.results.map((found) => found.name).slice(-2)).toEqual(["meeting-notes.md", "budget.csv"]);
  expect(paged.truncated).toBe(false);
  asked.length = 0;
  const single = await fileSearchPages(fetchPage);
  expect(asked).toEqual([[20, 0]]);
  expect(single).toEqual({ results: ranked.slice(0, 20), truncated: true, capped: false, canMore: false });
  // Never more than FILE_SEARCH_PAGES requests, even when nothing counts.
  asked.length = 0;
  const many = Array.from({ length: 500 }, (_, index) => hit(`review-${index}.txt`, true));
  await fileSearchPages(async (limit, offset) => { asked.push([limit, offset]); return { results: many.slice(offset, offset + limit), truncated: true }; }, () => false, undefined, { delayMs: 0 });
  expect(asked).toHaveLength(FILE_SEARCH_PAGES);
  expect(asked.at(-1)![1]).toBeLessThanOrEqual(200);
});

function Harness({ query }: { query: string }) {
  const search = useFileSearch(query, true, (found) => textOnlyHit(found, query));
  const textHits = search.results.filter((found) => textOnlyHit(found, query));
  return search.status === "ready" ? <FileSearchResults results={textHits} truncated={search.truncated} relativeTime={() => "now"} onOpen={() => undefined} label="Files whose text matches" /> : <p>loading</p>;
}

test("the hook asks the server for the later page and the text-only files are listed with their marked text", async () => {
  const api = mockApi({
    "GET /search?q=review&scope=files&limit=20": () => server(20, 0),
    "GET /search?q=review&scope=files&limit=50&offset=20": () => server(50, 20)
  });
  const view = await render(<Harness query="review" />);
  const list = await view.waitFor(() => view.container.querySelector('[aria-label="Files whose text matches"]'));
  const names = [...list.querySelectorAll(".search-result-title")].map((node) => node.textContent);
  expect(names).toEqual(["meeting-notes.md", "budget.csv"]);
  expect([...list.querySelectorAll(".search-result-snippet mark")].map((node) => node.textContent)).toEqual(["review", "review"]);
  expect(api.calls.map((call) => call.path)).toEqual(["/search?q=review&scope=files&limit=20", "/search?q=review&scope=files&limit=50&offset=20"]);
});
