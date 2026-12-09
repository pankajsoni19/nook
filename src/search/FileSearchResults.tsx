import { useEffect, useRef, useState } from "react";
import { FileText, Users } from "lucide-react";
import { api } from "../api";
import { isSearchable, searchErrorMessage, SEARCH_DEBOUNCE_MS, SEARCH_MAX_CHARS, type SearchSegment } from "./searchApi";
import { Marked } from "./Marked";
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
type State = { key: string; status: "ready" | "error"; results: FileSearchHit[]; truncated: boolean; error: string };

export const fileSearchPath = (query: string, limit = 20, offset = 0) =>
  `/search?${new URLSearchParams({ q: query.slice(0, SEARCH_MAX_CHARS), scope: "files", limit: String(limit), ...(offset ? { offset: String(offset) } : {}) })}`;

/** How many hits a page shows; later pages (D1727) are this big, at most FILE_SEARCH_PAGES requests in all. */
export const FILE_SEARCH_WANT = 20;
const LATER_PAGE = 50;
export const FILE_SEARCH_PAGES = 3;

type Page = { results: FileSearchHit[]; truncated: boolean };
/**
 * D1727: the ranked hits until `want` of them `count` (or the hits run out, or FILE_SEARCH_PAGES pages
 * were read). Without `count` this is the first page alone. The Files page counts the files its name
 * filter does not already show: when the best hits are all name matches (40 files called
 * review-upload-NN.txt), the files that match only in their text are on a later page.
 */
export async function fileSearchPages(fetchPage: (limit: number, offset: number) => Promise<Page>, count?: (hit: FileSearchHit) => boolean, want = FILE_SEARCH_WANT): Promise<Page> {
  let page = await fetchPage(want, 0);
  const results = [...page.results];
  for (let pages = 1; count && page.truncated && pages < FILE_SEARCH_PAGES && results.filter(count).length < want; pages += 1) {
    page = await fetchPage(LATER_PAGE, results.length);
    const seen = new Set(results.map((hit) => hit.id));
    results.push(...page.results.filter((hit) => !seen.has(hit.id)));
  }
  return { results, truncated: page.truncated };
}

/**
 * File search once typing pauses, while `enabled`. With `count` (D1727), later pages are read until
 * FILE_SEARCH_WANT hits pass it; it is read when the search runs, so it may change between renders.
 */
export function useFileSearch(query: string, enabled: boolean, count?: (hit: FileSearchHit) => boolean) {
  const active = enabled && isSearchable(query);
  const key = active ? query : "";
  const [loaded, setLoaded] = useState<State | null>(null);
  const countRef = useRef(count);
  countRef.current = count;
  useEffect(() => {
    if (!active) { setLoaded(null); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const fetchPage = (limit: number, offset: number) => api<Page>(fileSearchPath(query, limit, offset), { signal: controller.signal });
      fileSearchPages(fetchPage, countRef.current)
        .then((response) => setLoaded({ key, status: "ready", results: response.results, truncated: response.truncated, error: "" }))
        .catch((reason: unknown) => { if (!controller.signal.aborted) setLoaded({ key, status: "error", results: [], truncated: false, error: searchErrorMessage(reason) }); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, key]);
  const current = loaded && loaded.key === key ? loaded : null;
  return { active, status: !active ? "idle" as const : current?.status ?? "loading" as const, results: current?.results ?? [], truncated: current?.truncated ?? false, error: current?.error ?? "" };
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
