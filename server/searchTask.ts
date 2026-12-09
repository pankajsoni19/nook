import type { Database } from "bun:sqlite";
import { pageTexts, type FtsTextSource, type PreviewText, type SnippetStyle } from "./searchSnippets";

/**
 * One full-text search as data: what a search executor runs (server/searchExecutor.ts) or the server
 * runs itself (server/searchPool.ts). The ranked query's SQL and parameters are built on the server
 * by each search's own builder, its access predicate included, exactly as when the server ran them;
 * this module only runs them. It imports bun:sqlite's types and the preview helpers, never the
 * server's database or configuration, so an executor that loads it holds no secret and opens no
 * connection but its own.
 *
 * - Stage 1: `sql` with `params` (named, without the `$`: the connection is opened `strict`).
 * - Stage 2 (`page`): the previews of the first `limit` rows (all of them but those whose `skip`
 *   column holds one of its values), by their `fts_rowid`, from the same connection (D1721).
 */
export type SearchParams = Record<string, string | number | null>;
export type SearchPage = {
  readonly limit: number;
  readonly source: FtsTextSource;
  /** The FTS5 query stage 1 ran (its MATCH parameter). */
  readonly query: string;
  readonly style: SnippetStyle;
  readonly shortQuery?: "query" | "distinct";
  /** Rows not previewed (a poll shows its kind, not a preview). */
  readonly skip?: { readonly column: string; readonly values: readonly string[] };
};
export type SearchTask = { readonly sql: string; readonly params: SearchParams; readonly page?: SearchPage };
export type SearchRow = Record<string, unknown>;
/** Stage 1's rows, in order, and each row's preview (null where none was built). */
export type SearchTaskResult = { rows: SearchRow[]; texts: Array<PreviewText | null> };

/**
 * Why a search executor refuses `sql`, or null: it must be one statement that starts with SELECT or
 * WITH and names none of PRAGMA, VACUUM, ATTACH, DETACH (outside quotes and comments).
 */
export function refusedSearchSql(sql: string): string | null {
  const bare = sql
    .replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g, " ")
    .replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, " ")
    .trim();
  if (!/^(SELECT|WITH)\b/i.test(bare)) return "A search runs only a SELECT";
  if (/\b(PRAGMA|VACUUM|ATTACH|DETACH)\b/i.test(bare)) return "A search runs only a SELECT";
  if (/;\s*\S/.test(bare)) return "A search runs only one statement";
  return null;
}

/** Runs `task` on `conn`: the server's own connection (inline), or an executor's read-only one. */
export function runSearchTask(conn: Database, task: SearchTask): SearchTaskResult {
  const rows = conn.query(task.sql).all(task.params) as SearchRow[];
  const texts: Array<PreviewText | null> = rows.map(() => null);
  const page = task.page;
  if (page) {
    const chosen: number[] = [];
    for (let at = 0; at < Math.min(page.limit, rows.length); at += 1) {
      if (page.skip && page.skip.values.includes(rows[at]![page.skip.column] as string)) continue;
      chosen.push(at);
    }
    const built = pageTexts(conn, page.source, page.query, chosen.map((at) => rows[at]!.fts_rowid as number), page.style, { shortQuery: page.shortQuery ?? "query" });
    chosen.forEach((at, index) => { texts[at] = built[index]!; });
  }
  return { rows, texts };
}
