import { useSyncExternalStore } from "react";

/**
 * The address on screen, for the sidebar's current section (D1282). Apps move the address in many
 * places (App's navigate, Tasks' and Collections' own replaceState calls, Goals' period), so the
 * signal wraps `history.pushState` / `replaceState` once and tells subscribers after each write, as
 * Back and Forward (popstate) do. It only reads: nothing here changes where anyone goes.
 */

const listeners = new Set<() => void>();
/** Told after a pushState / replaceState only (not Back or Forward): see `subscribeHistoryWrites`. */
const writeListeners = new Set<() => void>();
/**
 * The history object that is wrapped. Kept per object, not as a flag: a page whose window gets a new
 * history (each test file's fresh DOM in one process) must wrap that one, or no write would be told.
 */
let installedOn: History | null = null;
let queued = false;
let writeQueued = false;

function notifyWrite() {
  if (writeQueued) return;
  writeQueued = true;
  queueMicrotask(() => { writeQueued = false; for (const listener of [...writeListeners]) listener(); });
}

function notify() {
  if (queued) return;
  queued = true;
  // After the write's own handler finishes (a write inside a render must not set state there).
  queueMicrotask(() => { queued = false; for (const listener of [...listeners]) listener(); });
}

function install() {
  if (typeof window === "undefined" || installedOn === window.history) return;
  const history = window.history;
  installedOn = history;
  for (const name of ["pushState", "replaceState"] as const) {
    const original = history[name];
    history[name] = function (this: History, ...args: Parameters<History["pushState"]>) {
      const result = original.apply(this, args);
      notify();
      notifyWrite();
      return result;
    };
  }
  window.addEventListener("popstate", notify);
}

function subscribe(listener: () => void) {
  install();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => typeof window === "undefined" ? "" : `${window.location.pathname}${window.location.search}`;

/**
 * Calls `listener` after each history write (pushState / replaceState, in a microtask), not on Back or
 * Forward: a mounted module follows a move into itself made from outside it (the bell, ⌘K, a link in
 * another pane), while popstate keeps its own handling (a Back that only closed a dialog).
 */
export function subscribeHistoryWrites(listener: () => void) {
  install();
  writeListeners.add(listener);
  return () => { writeListeners.delete(listener); };
}

/** The path and query on screen, following every history write. */
export function useLocationHref() {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** `/contacts/deals?book=x` → its path and query. */
export function splitHref(href: string) {
  const at = href.indexOf("?");
  return at < 0 ? { pathname: href, search: "" } : { pathname: href.slice(0, at), search: href.slice(at) };
}

/**
 * Sent after the sidebar moved the app on screen to another of its own sections (D1282): the app
 * reads the address again, as on Back and Forward, without remounting (Tasks keeps its loaded lists).
 */
export const SHELL_ROUTE_EVENT = "nook:shell-route";
export const announceShellRoute = () => { window.dispatchEvent(new Event(SHELL_ROUTE_EVENT)); };
