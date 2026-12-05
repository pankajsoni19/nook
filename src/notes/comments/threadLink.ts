import { parseRoute } from "../../router";

/**
 * `?thread=<root id>` on a note's URL (docs/plan/NOTE_COMMENTS.md D1442): a mail link, a
 * notification, or Copy link opens the note with the comments panel on that thread. The client reads
 * it once; the route's own `replaceState` then writes the note's URL without it, so Back never opens
 * the thread again. Only a UUID is taken.
 */

const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The thread id an in-app path or href carries, or null (not a UUID, or no `thread`). */
export function threadParam(href: string): string | null {
  const mark = href.indexOf("?");
  if (mark < 0) return null;
  const value = new URLSearchParams(href.slice(mark).split("#", 1)[0]).get("thread");
  return value && THREAD_ID.test(value) ? value.toLowerCase() : null;
}

/** The path without its `thread` parameter (the rest of the query kept). */
export function withoutThreadParam(href: string): string {
  const mark = href.indexOf("?");
  if (mark < 0) return href;
  const params = new URLSearchParams(href.slice(mark));
  params.delete("thread");
  const rest = params.toString();
  return `${href.slice(0, mark)}${rest ? `?${rest}` : ""}`;
}

export type ThreadRequest = { threadId: string; noteId: string | null; shortId: string | null; seq: number };

/** A note path with `?thread=`: which note (its id, or its friendly short id) and which thread. Null otherwise. */
export function threadRequestFrom(href: string, seq: number): ThreadRequest | null {
  const threadId = threadParam(href);
  if (!threadId) return null;
  let route: ReturnType<typeof parseRoute>;
  try { route = parseRoute(withoutThreadParam(href)); } catch { return null; }
  if (route.app !== "notes") return null;
  const shortId = route.pending?.kind === "note" ? route.pending.ref : null;
  if (!route.noteId && !shortId) return null;
  return { threadId, noteId: route.noteId, shortId, seq };
}

/**
 * How an in-app path from a notification (the bell, Notifications) or the Inbox opens: a note path
 * opens that note through the Notes loader (`select` when Notes is already on screen, so the open note
 * is saved first and the same note just gets the panel request), a friendly note URL this tab cannot
 * name is "missing", anything else is a plain route. Final QA d1: a notification on a note used to
 * navigate without selecting the note, so Notes showed "Select a note".
 */
export type InAppPathTarget = { kind: "note"; noteId: string; within: boolean } | { kind: "missing-note" } | { kind: "route" };

export function inAppPathTarget(path: string, notes: readonly { id: string; short_id?: string | null }[], activeApp: string): InAppPathTarget {
  let route: ReturnType<typeof parseRoute>;
  try { route = parseRoute(withoutThreadParam(path)); } catch { return { kind: "route" }; }
  if (route.app !== "notes") return { kind: "route" };
  const pending = route.pending?.kind === "note" ? route.pending.ref : null;
  const noteId = route.noteId ?? (pending ? notes.find((item) => item.short_id === pending)?.id ?? null : null);
  if (noteId) return { kind: "note", noteId, within: activeApp === "notes" };
  return pending ? { kind: "missing-note" } : { kind: "route" };
}
