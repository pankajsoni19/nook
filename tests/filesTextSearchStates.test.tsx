import { expect, test } from "bun:test";
import { installDom, mockApi, render, reply } from "./support/dom";
import { fileCountLabel, fileCountParts } from "../src/files/fileActions";

/**
 * D1739: the Files page's text search when it is slow, limited or failing. A failed later page keeps
 * what was read; a pending search shows "Searching file text…", never "No matches"; a 429 waits for
 * its Retry-After (bounded) and retries once; a failed one says so with Try again; "N in text" jumps
 * to the "In file text" list and is the next Tab stop after the filter box.
 */
installDom("http://nook.test/files");
const { act } = await import("react");
const { ApiError } = await import("../src/api");
const { fileSearchPages, retryDelay, FILE_SEARCH_RETRY_MAX_MS } = await import("../src/search/FileSearchResults");
const { FilesApp } = await import("../src/files/FilesApp");
type Hit = import("../src/search/FileSearchResults").FileSearchHit;

const stamp = "2026-12-01T00:00:00Z";
const hit = (name: string): Hit => ({
  id: `id-${name}`, name, folder_id: "f1", mime_type: "text/plain", size_bytes: 10, owner_name: "Ada Admin", is_owner: 1, updated_at: stamp,
  title: [{ text: name, hit: false }], snippet: [{ text: "We agreed to ", hit: false }, { text: "launch", hit: true }, { text: " it", hit: false }]
});

test("D1: a later page that fails (a 429) keeps the hits already read, marked truncated, and asks for nothing more", async () => {
  const first = Array.from({ length: 20 }, (_, index) => hit(`name-${index}.txt`));
  const asked: number[] = [];
  const result = await fileSearchPages(async (limit, offset) => {
    asked.push(offset);
    if (offset > 0) throw new ApiError("Too many searches", 429, {}, 3);
    return { results: first.slice(0, limit), truncated: true };
  }, () => false, undefined, { delayMs: 0 });
  expect(asked).toEqual([0, 20]);
  expect(result.results).toHaveLength(20);
  expect(result.truncated).toBe(true);
  // A failed first page is still an error.
  await expect(fileSearchPages(async () => { throw new ApiError("Too many searches", 429); }, () => false, undefined, { delayMs: 0 })).rejects.toThrow("Too many searches");
});

test("D3: the Files page searches file text only after a longer pause than 300 ms keys (the shared search debounce)", async () => {
  const { FILES_TEXT_DEBOUNCE_MS } = await import("../src/search/FileSearchResults");
  const { SEARCH_DEBOUNCE_MS } = await import("../src/search/searchApi");
  expect(FILES_TEXT_DEBOUNCE_MS).toBeGreaterThanOrEqual(400);
  expect(FILES_TEXT_DEBOUNCE_MS).toBeGreaterThan(SEARCH_DEBOUNCE_MS);
  const source = await Bun.file(new URL("../src/files/FilesApp.tsx", import.meta.url)).text();
  expect(source).toContain("useFileSearch(query, data !== null, (hit) => textOnlyHit(hit, query), FILES_TEXT_DEBOUNCE_MS)");
});

test("D3: a later page waits a moment, and a keystroke meanwhile (the abort) cancels it", async () => {
  const controller = new AbortController();
  const asked: number[] = [];
  const running = fileSearchPages(async (limit, offset) => { asked.push(offset); return { results: Array.from({ length: limit }, (_, index) => hit(`n-${offset + index}`)), truncated: true }; },
    () => false, undefined, { delayMs: 200, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  await expect(running).rejects.toThrow();
  expect(asked).toEqual([0]);
});

test("a 429 waits for its Retry-After when it is at most five seconds; a longer one and other failures are not retried", () => {
  expect(retryDelay(new ApiError("x", 429, {}, 2))).toBe(2000);
  expect(retryDelay(new ApiError("x", 429, {}, 5))).toBe(5000);
  // D1752: a person's pause after a too-slow search (20 s or more) is said at once, not after a silent wait.
  expect(retryDelay(new ApiError("x", 429, { code: "SEARCH_BUSY", reason: "cooldown" }, 20))).toBeNull();
  expect(retryDelay(new ApiError("x", 429, {}, 60))).toBeNull();
  // A server with no room (SEARCH_BUSY 503, Retry-After 2) is retried once like a 429; a too-slow search never.
  expect(retryDelay(new ApiError("x", 503, { code: "SEARCH_BUSY", reason: "server_busy" }, 2))).toBe(2000);
  expect(retryDelay(new ApiError("x", 503, { code: "SEARCH_TOO_SLOW" }))).toBeNull();
  expect(FILE_SEARCH_RETRY_MAX_MS).toBe(5000);
  expect(retryDelay(new ApiError("x", 429))).toBe(1000);
  expect(retryDelay(new ApiError("x", 500))).toBeNull();
  expect(retryDelay(new TypeError("offline"))).toBeNull();
});

test("the count's parts always read as the count label", () => {
  for (const [shown, total, hits, more] of [[3, 12, 2, false], [12, 12, 2, true], [0, 12, 2, false], [0, 12, 0, false], [3, 12, 0, false]] as const) {
    const parts = fileCountParts(shown, total, hits, more);
    expect(parts.names + (parts.names && parts.text ? " · " : "") + (parts.text ?? "")).toBe(fileCountLabel(shown, total, hits, more));
  }
  expect(fileCountParts(40, 42, 2)).toEqual({ names: "40 of 42 files", text: "2 in text" });
});

// ---- The page ----

const doc = (name: string) => ({ id: `id-${name}`, name, folder_id: "f1", owner_id: "u1", owner_name: "Ada Admin", is_owner: 1, mime_type: "text/plain", preview_kind: "text", size_bytes: 10,
  visibility: "private", sharing_override: 0, created_at: stamp, updated_at: stamp, deleted_at: null });
const documents = ["review-01.txt", "review-02.txt", "meeting-notes.md", "budget.csv"].map(doc);
const folders = [{ id: "f1", name: "Default", parent_id: null, is_default: 1, is_owner: 1, owner_name: "Ada Admin", created_at: stamp, updated_at: stamp }];
const searchPath = (q: string) => `/search?q=${q}&scope=files&limit=20`;
const props = { userId: "u1", displayName: "Ada Admin", navigate: () => undefined, flash: () => undefined, onHome: () => undefined, onSettings: () => undefined, onSignOut: () => undefined };
const base = { "GET /folders?include=system": () => ({ folders }), "GET /files": () => ({ documents }) };

async function typeFilter(view: Awaited<ReturnType<typeof render>>, text: string) {
  const input = await view.waitFor(() => document.querySelector<HTMLInputElement>('input[aria-label="Filter files by name"]'));
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input;
}
const textOf = () => document.querySelector("#file-list")?.textContent ?? "";

test("D2: while the text search runs the list says so (no \"No matches\"); a failure offers Try again, which searches again", async () => {
  let answer: "hold" | "fail" | "found" = "hold";
  let release: () => void = () => undefined;
  const api = mockApi({
    ...base,
    [`GET ${searchPath("launch")}`]: async () => {
      if (answer === "hold") await new Promise<void>((resolve) => { release = resolve; });
      if (answer === "fail") return reply(500, { error: "Server error" });
      return { results: [hit("meeting-notes.md")], truncated: false };
    }
  });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  await typeFilter(view, "launch");
  await view.waitFor(() => textOf().includes("Searching file text…"));
  expect(textOf()).not.toContain("No matches");
  answer = "fail";
  await act(async () => { release(); });
  await view.waitFor(() => textOf().includes("Couldn’t search file text."));
  expect(textOf()).not.toContain("No matches");
  answer = "found";
  await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click(); });
  await view.waitFor(() => document.querySelector('[aria-label="Files whose text matches"]'));
  expect(api.calls.filter((call) => call.path === searchPath("launch"))).toHaveLength(2);
  expect(document.querySelector(".file-count")!.textContent).toBe("1 in file text");
});

test("D1752: a search stopped as too slow, or refused during the person's pause, shows the server's words at once (Try again stays)", async () => {
  const slow = "This search took too long and was stopped. Try more specific words.";
  const paused = "Your last search took too long, so search is paused for you for about 20 seconds. Try more specific words.";
  const api = mockApi({
    ...base,
    [`GET ${searchPath("slow")}`]: () => reply(503, { error: slow, code: "SEARCH_TOO_SLOW" }),
    [`GET ${searchPath("paused")}`]: () => reply(429, { error: paused, code: "SEARCH_BUSY", reason: "cooldown" }, { "Retry-After": "20" })
  });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  await typeFilter(view, "slow");
  await view.waitFor(() => textOf().includes(slow));
  expect(textOf()).not.toContain("Couldn’t search file text.");
  expect([...document.querySelectorAll("#file-list button")].some((button) => button.textContent === "Try again")).toBe(true);
  const started = performance.now();
  await typeFilter(view, "paused");
  await view.waitFor(() => textOf().includes(paused));
  // At once (after the typing pause, not a silent five-second retry), and asked once.
  expect(performance.now() - started).toBeLessThan(2_000);
  expect(api.calls.filter((call) => call.path === searchPath("paused"))).toHaveLength(1);
  expect(textOf()).not.toContain("Searching file text…");
  // BL-8: the pause counts down (SearchPauseNotice): the live region says it once, never as an alert.
  const notice = document.querySelector("#file-list .search-pause")!;
  expect(notice.querySelector("[aria-hidden=\"true\"]")!.textContent).toBe(paused);
  expect(notice.querySelector("[aria-live=\"polite\"]")!.textContent).toBe(paused);
  expect([...document.querySelectorAll("[role=\"alert\"]")].some((node) => node.textContent?.includes("paused"))).toBe(false);
  // A new answer replaces it.
  await typeFilter(view, "slow");
  await view.waitFor(() => textOf().includes(slow));
  expect(document.querySelector(".search-pause")).toBeNull();
});

test("D2: \"No matches\" only once the text search has found nothing too, and its words say both were searched", async () => {
  mockApi({ ...base, [`GET ${searchPath("zebra")}`]: () => ({ results: [], truncated: false }) });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  await typeFilter(view, "zebra");
  await view.waitFor(() => textOf().includes("No matches"));
  expect(textOf()).toContain("No file names or file text here match “zebra”.");
  // One letter is not searched in file text: the words say names only.
  await typeFilter(view, "z");
  await view.waitFor(() => textOf().includes("No file names here match “z”."));
});

test("D4: \"N in text\" jumps to the In file text list, and is the next Tab stop after the filter box", async () => {
  mockApi({ ...base, [`GET ${searchPath("review")}`]: () => ({ results: [hit("review-01.txt"), hit("meeting-notes.md"), hit("budget.csv")], truncated: false }) });
  const view = await render(<FilesApp {...props} />);
  await view.waitFor(() => document.querySelector(".file-row"));
  const input = await typeFilter(view, "review");
  const jump = await view.waitFor(() => document.querySelector<HTMLButtonElement>(".file-count .file-count-text"));
  expect(document.querySelector(".file-count")!.textContent).toBe("2 of 4 files · 2 in text");
  expect(jump.getAttribute("aria-label")).toBe("2 in text: show the files whose text matches");
  await act(async () => { input.focus(); input.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); });
  expect(document.activeElement).toBe(jump);
  await act(async () => { jump.click(); });
  const heading = document.querySelector(".file-text-hits-title")!;
  expect(heading.textContent).toBe("In file text");
  expect(document.activeElement).toBe(heading);
  // Shift+Tab from the link goes back to the filter box.
  await act(async () => { jump.focus(); jump.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); });
  expect(document.activeElement).toBe(input);
});
