import { useCallback, useEffect, useRef, useState } from "react";
import { FileText, Users } from "lucide-react";
import { api, ApiError } from "../api";
import { isSearchable, searchErrorMessage, searchPoolCode, SEARCH_DEBOUNCE_MS, SEARCH_MAX_CHARS, type SearchSegment } from "./searchApi";
import { Marked } from "./Marked";
import { searchPauseOf, type SearchPause } from "../ui/SearchPauseNotice";
import "./search.css";

/**
 * Files in search (lane FTS, migration 060): names and the text of Files text documents, found by
 * `GET /api/search?scope=files` on the Files full-text index, best first. Access is part of the query
 * (the Files list access, as `read_document_text`). Hits are text segments rendered as React text.
 * Used by the Files facet of the notes search and by the Files filter ("In file text").
 */

export type FileSearchHit = {
  id: string; name: string; title: SearchSegment[]; snippet: SearchSegment[]; folder_id: string | null; mime_type: string; size_bytes: number;
  owner_name: string; is_owner: 0 | 1; updated_at: string;
};
type State = { key: string; status: "ready" | "error"; results: FileSearchHit[]; truncated: boolean; capped: boolean; canMore: boolean; error: string; code?: ReturnType<typeof searchPoolCode>; pause?: SearchPause | null };

export const fileSearchPath = (query: string, limit = 20, offset = 0) =>
  `/search?${new URLSearchParams({ q: query.slice(0, SEARCH_MAX_CHARS), scope: "files", limit: String(limit), ...(offset ? { offset: String(offset) } : {}) })}`;

/** How many hits a page shows; later pages (D1727) are this big, at most FILE_SEARCH_PAGES requests in all. */
export const FILE_SEARCH_WANT = 20;
const LATER_PAGE = 50;
export const FILE_SEARCH_PAGES = 3;

type Page = { results: FileSearchHit[]; truncated: boolean };
/**
 * D1749: `capped` is true when the reading stopped at its page cap with more hits on the server and
 * fewer than `want` counted, so the page can say it looked at the first `results.length` matches only;
 * `canMore` when the next page is still within the server's offset limit (FILE_SEARCH_MAX_OFFSET).
 */
type Pages = Page & { capped: boolean; canMore: boolean };
/** The server's largest `offset` for scope=files (server/searchRoutes.ts MAX_FILES_OFFSET, D1749). */
export const FILE_SEARCH_MAX_OFFSET = 1_000;
/** How many pages of LATER_PAGE one "Check more matches" reads at most (D1749). */
export const FILE_SEARCH_MORE_PAGES = 2;
const cappedPages = (results: FileSearchHit[], truncated: boolean, short: boolean): Pages => {
  const capped = truncated && short;
  return { results, truncated, capped, canMore: capped && results.length <= FILE_SEARCH_MAX_OFFSET };
};

/** How long a later page waits after the one before it (a keystroke meanwhile cancels it), so typing does not spend the search limit on pages nobody reads. */
export const FILE_SEARCH_PAGE_DELAY_MS = 450;
/** The longest a rate-limited search waits (its Retry-After, at most this) before its one retry. */
export const FILE_SEARCH_RETRY_MAX_MS = 5_000;
/** The Files page waits this long after the last key before searching file text (D1739: at 300 ms a key the shared 300 ms debounce searched on every key, and about 30 keys reached the search limit, 20 in 10 s). */
export const FILES_TEXT_DEBOUNCE_MS = 450;

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
  signal?.addEventListener("abort", stop, { once: true });
});

/**
 * D1727: the ranked hits until `want` of them `count` (or the hits run out, or FILE_SEARCH_PAGES pages
 * were read). Without `count` this is the first page alone. The Files page counts the files its name
 * filter does not already show: when the best hits are all name matches (40 files called
 * review-upload-NN.txt), the files that match only in their text are on a later page.
 *
 * D1739: a later page is asked for only when the one before was truncated and the wanted hits are
 * still short, after FILE_SEARCH_PAGE_DELAY_MS (`signal` cancels the wait); if it fails (a 429, an
 * outage) the hits already read are kept, marked truncated, and no further page is asked for. Only a
 * failed first page throws.
 */
export async function fileSearchPages(fetchPage: (limit: number, offset: number) => Promise<Page>, count?: (hit: FileSearchHit) => boolean, want = FILE_SEARCH_WANT, options: { signal?: AbortSignal; delayMs?: number } = {}): Promise<Pages> {
  let page = await fetchPage(want, 0);
  const results = [...page.results];
  const short = () => !!count && results.filter(count).length < want;
  let pages = 1;
  for (; count && page.truncated && pages < FILE_SEARCH_PAGES && short(); pages += 1) {
    await wait(options.delayMs ?? FILE_SEARCH_PAGE_DELAY_MS, options.signal);
    try {
      page = await fetchPage(LATER_PAGE, results.length);
    } catch (reason) {
      if (options.signal?.aborted) throw reason;
      return cappedPages(results, true, short());
    }
    const seen = new Set(results.map((hit) => hit.id));
    results.push(...page.results.filter((hit) => !seen.has(hit.id)));
  }
  return cappedPages(results, page.truncated, pages >= FILE_SEARCH_PAGES && short());
}

/**
 * D1749: "Check more matches" after a capped search: up to FILE_SEARCH_MORE_PAGES more pages from where
 * `previous` stopped, while the server has more, fewer than `want` hits count, and the offset stays
 * within FILE_SEARCH_MAX_OFFSET. A failed page keeps what was read and throws only if nothing new came.
 */
export async function fileSearchMore(fetchPage: (limit: number, offset: number) => Promise<Page>, previous: Pages, count: (hit: FileSearchHit) => boolean, want = FILE_SEARCH_WANT, options: { signal?: AbortSignal; delayMs?: number } = {}): Promise<Pages> {
  const results = [...previous.results];
  const short = () => results.filter(count).length < want;
  let truncated = previous.truncated;
  for (let pages = 0; truncated && short() && pages < FILE_SEARCH_MORE_PAGES && results.length <= FILE_SEARCH_MAX_OFFSET; pages += 1) {
    if (pages > 0) await wait(options.delayMs ?? FILE_SEARCH_PAGE_DELAY_MS, options.signal);
    let page: Page;
    try {
      page = await fetchPage(LATER_PAGE, results.length);
    } catch (reason) {
      if (options.signal?.aborted || pages === 0) throw reason;
      return cappedPages(results, true, short());
    }
    const seen = new Set(results.map((hit) => hit.id));
    results.push(...page.results.filter((hit) => !seen.has(hit.id)));
    truncated = page.truncated;
  }
  return cappedPages(results, truncated, short());
}

/**
 * How long to wait before silently retrying a refused search once: its Retry-After (1 s without one).
 * A 429, or a search the server had no room for (`SEARCH_BUSY` 503). null for other failures, and
 * when Retry-After is above FILE_SEARCH_RETRY_MAX_MS (D1752: a person's pause after a too-slow search
 * is 20 s or more, so the page says so at once instead of "Searching…" and then a failure).
 */
export function retryDelay(reason: unknown): number | null {
  if (!(reason instanceof ApiError)) return null;
  if (reason.status !== 429 && !(reason.status === 503 && searchPoolCode(reason) === "SEARCH_BUSY")) return null;
  const ms = Math.max(0, (reason.retryAfter ?? 1) * 1000);
  return ms > FILE_SEARCH_RETRY_MAX_MS ? null : ms;
}

/**
 * File search once typing pauses, while `enabled`. With `count` (D1727), later pages are read until
 * FILE_SEARCH_WANT hits pass it; it is read when the search runs, so it may change between renders.
 * D1739: a rate-limited first page waits for its Retry-After (bounded) and is retried once, still
 * "loading" meanwhile (a new keystroke cancels the wait); `retry()` runs a failed search again.
 * `debounceMs`: how long typing must pause first (the Files page waits FILES_TEXT_DEBOUNCE_MS).
 */
export function useFileSearch(query: string, enabled: boolean, count?: (hit: FileSearchHit) => boolean, debounceMs = SEARCH_DEBOUNCE_MS) {
  const active = enabled && isSearchable(query);
  const key = active ? query : "";
  const [loaded, setLoaded] = useState<State | null>(null);
  const [attempt, setAttempt] = useState(0);
  const countRef = useRef(count);
  countRef.current = count;
  const [more, setMore] = useState<{ key: string; status: "loading" | "error" } | null>(null);
  const moreRef = useRef<AbortController | null>(null);
  useEffect(() => {
    moreRef.current?.abort();
    setMore(null);
    if (!active) { setLoaded(null); return; }
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      const fetchPage = (limit: number, offset: number) => api<Page>(fileSearchPath(query, limit, offset), { signal });
      const run = () => fileSearchPages(fetchPage, countRef.current, FILE_SEARCH_WANT, { signal });
      run()
        .catch(async (reason: unknown) => {
          const delay = retryDelay(reason);
          if (delay === null || signal.aborted) throw reason;
          await wait(delay, signal);
          return run();
        })
        .then((response) => { if (!signal.aborted) setLoaded({ key, status: "ready", ...response, error: "" }); })
        .catch((reason: unknown) => { if (!signal.aborted) setLoaded({ key, status: "error", results: [], truncated: false, capped: false, canMore: false, error: searchErrorMessage(reason), code: searchPoolCode(reason), pause: searchPauseOf(reason) }); });
    }, debounceMs);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, key, attempt]);
  const current = loaded && loaded.key === key ? loaded : null;
  const retry = useCallback(() => { setLoaded(null); setAttempt((value) => value + 1); }, []);
  // D1749: one press reads up to FILE_SEARCH_MORE_PAGES more pages; a new query aborts it.
  const loadMore = useCallback(() => {
    const count = countRef.current;
    if (!current || !current.canMore || !count || (more && more.key === key && more.status === "loading")) return;
    moreRef.current?.abort();
    const controller = new AbortController();
    moreRef.current = controller;
    const { signal } = controller;
    setMore({ key, status: "loading" });
    fileSearchMore((limit, offset) => api<Page>(fileSearchPath(query, limit, offset), { signal }), current, count, FILE_SEARCH_WANT, { signal })
      .then((response) => { if (!signal.aborted) { setLoaded({ key, status: "ready", ...response, error: "" }); setMore(null); } })
      .catch(() => { if (!signal.aborted) setMore({ key, status: "error" }); });
  }, [current, key, query, more]);
  useEffect(() => () => moreRef.current?.abort(), []);
  const moreStatus = more && more.key === key ? more.status : "idle" as const;
  return { active, status: !active ? "idle" as const : current?.status ?? "loading" as const, results: current?.results ?? [], truncated: current?.truncated ?? false, capped: current?.capped ?? false, canMore: current?.canMore ?? false, moreStatus, loadMore, error: current?.error ?? "", code: current?.code ?? null, pause: current?.pause ?? null, retry };
}

/** Whether the text matched (a snippet with a highlighted word), not only the name. */
export const matchedText = (hit: FileSearchHit) => hit.snippet.some((segment) => segment.hit);

export function FileSearchResults({ results, truncated, relativeTime, onOpen, label = "File results" }: {
  results: FileSearchHit[];
  truncated: boolean;
  relativeTime: (value: string) => string;
  onOpen: (hit: FileSearchHit) => void;
  label?: string;
}) {
  return <ul className="search-results whiteboard-search-results file-search-results" aria-label={label}>
    {results.map((hit) => <li key={hit.id} className="search-result whiteboard-search-result file-search-result">
      <button type="button" onClick={() => onOpen(hit)}>
        <span className="search-result-title"><FileText className="whiteboard-search-icon" aria-hidden="true" /><Marked segments={hit.title} fallback={hit.name} /></span>
        {matchedText(hit) && <span className="search-result-snippet"><Marked segments={hit.snippet} fallback="" /></span>}
        <span className="search-result-meta">
          <span>File</span>
          {hit.is_owner === 0 && <span className="search-result-owner"><Users aria-hidden="true" />{hit.owner_name}</span>}
          <time dateTime={hit.updated_at}>{relativeTime(hit.updated_at)}</time>
        </span>
      </button>
    </li>)}
    {truncated && <li className="search-results-more" role="presentation">Showing the top {results.length} matches. Add words to narrow the search.</li>}
  </ul>;
}
