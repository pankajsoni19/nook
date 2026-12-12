/**
 * Search across modules (§B.12): `GET /api/search?scope=all&q=` fans out to every scope the caller
 * has (built-in: notes, cards, events, files, whiteboards, collections, reports, chats, D1341; plus each
 * registered module scope)
 * and returns the top results per scope under its header. A module scope's own query is
 * `GET /api/search?scope=<scope>&q=`.
 */
import type { WorkKind } from "./workRefs";

/** One result of a registered module scope. Titles and snippets are plain text with optional highlight ranges. */
export type ModuleSearchResult = {
  /** A work kind, or `channel` / `message` (Messages: neither is a linkable work item, D1501; message hits come from MSG-B, D1541). */
  kind: WorkKind | "channel" | "message";
  id: string;
  title: string;
  snippet?: string;
  /** Relative in-app path. */
  href: string;
  updatedAt?: string;
  /** Messages' `channels` scope (D1562): true for a private channel, so the palette draws a lock. */
  private?: boolean;
};

/**
 * What every built-in hit also carries as `ref` (D1342), beside its scope's own fields: the item's
 * kind and id, its plain title, and its in-app href. Chats are not a work kind (they cannot be linked).
 */
export type SearchItemRef = { kind: WorkKind | "chat"; id: string; title: string; href: string };

export type SearchSection = {
  scope: string;
  label: string;
  /** Built-in scopes keep their own result shapes (as `scope=notes` etc. return them); module scopes use ModuleSearchResult. */
  results: unknown[];
  truncated: boolean;
  error?: string;
  /** With `error`: `SEARCH_TOO_SLOW` (stopped at the deadline) or `SEARCH_BUSY` (not run: too many searches); absent for other failures. */
  code?: string;
  /** With `SEARCH_BUSY`: `cooldown` (the caller's own pause after a too-slow search), `own_limit` or `server_busy`. */
  reason?: string;
  /** With reason `cooldown`: the seconds left of the pause (as the 429's Retry-After says). */
  retryAfter?: number;
};

export type AllSearchResponse = { sections: SearchSection[] };
export const ALL_SEARCH_PER_SCOPE = 5;
