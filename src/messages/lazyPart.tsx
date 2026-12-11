import { Component, lazy, Suspense, useEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentType, type ErrorInfo, type ReactNode } from "react";
import { softImport } from "../chunkReload";
import { buildWatch } from "../update/buildWatch";
import { reloadPage } from "../update/reload";
import { appName } from "../appName";

/**
 * MSG-E (D1588): a part of Messages that loads on first use (a dialog, a view, card buttons, an agent's
 * row, link previews). The import is a soft one (chunkReload's `softImport`): a failure never reloads
 * the page under someone typing, and it is still reported, so after a release the app's new-version
 * notice offers the reload as everywhere else. `hint`: a word of the chunk's file name.
 *
 * MSG-E fixes (A4), when the code fails to load:
 * - `quiet` (decoration, the link previews): nothing at all in its place (the links work without it);
 *   the next mount (another message, a navigation) quietly tries again.
 * - otherwise ONE notice per failed part on screen ("This part couldn't load." with Retry), however many
 *   places use it; the others show nothing. Retry tries every place again; a second failure (browsers
 *   may keep a failed module) offers Reload instead, and when a newer build is known, the app's
 *   new-version notice is the way (no button of its own).
 * - `floating` (a dialog or sheet): the notice is a small panel centred in the screen, where the sheet
 *   would be, with Retry and Close; never over the composer.
 * A real error while the loaded part renders is NOT this: it goes on to the app's error boundary (which
 * logs it), as it would from any other component; nothing is swallowed.
 */
export type PartOptions = { floating?: boolean; quiet?: boolean };
/**
 * Review G (D1609): a part never suspends anything above it (a suspension caught higher up hid the
 * composer: focus left it and keys were lost). While its code loads after a failed preload (or a part
 * with no `hold`), its own Suspense shows `wait` (or `hold`, else nothing) in its place. `frame`: where
 * the failure notice goes (the @ list: inside its popover, where the list would be).
 */
export type PartShape<P> = PartOptions & { wait?: (props: P) => ReactNode; frame?: (props: P, notice: ReactNode) => ReactNode };

/** A load failure (the only thing PartBoundary handles itself). */
export class PartLoadError extends Error {
  constructor(hint: string, readonly reason: unknown) {
    super(`The ${hint} part could not load`);
    this.name = "PartLoadError";
  }
}

/** Every part's module-level state, so tests can start clean (`resetLazyParts`). */
const resets = new Set<() => void>();
export const resetLazyParts = () => { for (const reset of resets) reset(); };

/**
 * MSG-F review (H1, D1604): a part already fetched renders at once, never through Suspense (React shows a
 * suspended boundary's content at least 300 ms after its fallback, which made a local chunk "take"
 * 350 ms on first use). `preload()` fetches it ahead (at idle, on intent); `hold` (the edit box, the
 * full picker): what stands in its place while it loads, instead of suspending. After a failed load the
 * part goes through Suspense and the notice below.
 */
export type Part<P> = ComponentType<P> & {
  preload: () => Promise<void>;
  /** Review G: the code could not load (a failed preload or use) and is not in yet: hosts stop relying on it (the @ list's keys go back to the box). */
  useFailed: () => boolean;
  /** MSG-I: the code is in, or could not load (nothing more to wait for). */
  useSettled: () => boolean;
};

export function lazyPart<P extends object>(hint: string, load: () => Promise<ComponentType<P>>, options: boolean | PartShape<P> = false, hold?: (props: P) => ReactNode): Part<P> {
  const { floating = false, quiet = false, wait, frame } = typeof options === "boolean" ? { floating: options } as PartShape<P> : options;
  /** Load failures in a row (the second offers Reload). */
  let failures = 0;
  /** The loaded component, once there (rendered directly from then on). */
  let ready: ComponentType<P> | null = null;
  let warming: Promise<void> | null = null;
  /** A `hold` part whose preload failed goes through Suspense (and its notice) from then on. */
  let warmFailed = false;
  /** Who follows `useFailed` (the load state changed). */
  const statusWatchers = new Set<() => void>();
  const status = () => { for (const watcher of [...statusWatchers]) watcher(); };
  const settle = (component: ComponentType<P>) => { ready = component; failures = 0; status(); };
  const make = () => lazy(() => softImport(hint, load).then((component) => {
    settle(component);
    return { default: component };
  }, (reason: unknown) => {
    failures += 1;
    status();
    throw new PartLoadError(hint, reason);
  }));
  let current = make();
  // Retry in one place tries again everywhere this part failed (every row's agent state, say).
  const places = new Set<() => void>();
  /** The failed places, in the order they failed: the first one still mounted holds the notice. */
  const failed: object[] = [];
  const watchers = new Set<() => void>();
  const changed = () => { for (const watcher of [...watchers]) watcher(); };
  const preload = () => ready ? Promise.resolve() : warming ??= softImport(hint, load).then(settle, () => { warming = null; warmFailed = true; status(); }).finally(changed);
  resets.add(() => { failures = 0; ready = null; warming = null; warmFailed = false; current = make(); places.clear(); failed.length = 0; watchers.clear(); status(); });
  const failedNow = () => !ready && (warmFailed || failures > 0);
  const subscribe = (watcher: () => void) => { statusWatchers.add(watcher); return () => { statusWatchers.delete(watcher); }; };
  const useFailed = () => useSyncExternalStore(subscribe, failedNow, failedNow);
  const settledNow = () => ready !== null || failedNow();
  const useSettled = () => useSyncExternalStore(subscribe, settledNow, settledNow);

  function Part(props: P) {
    const [attempt, setAttempt] = useState(0);
    const [, rerender] = useReducer((value: number) => value + 1, 0);
    const self = useRef<object>({});
    /** Review G: what this place renders keeps its type for an attempt (the lazy that loaded it stays, so a re-render never swaps it for the loaded component and remounts the part, losing its state). */
    const chosen = useRef<{ attempt: number; component: ComponentType<P> } | null>(null);
    const holding = !ready && hold !== undefined && !warmFailed;
    useEffect(() => {
      const again = () => setAttempt((value) => value + 1);
      const me = self.current;
      places.add(again);
      watchers.add(rerender);
      // A failure caught before this effect ran (the boundary catches in the commit, effects come after).
      if (failed.length) rerender();
      return () => {
        places.delete(again);
        watchers.delete(rerender);
        const at = failed.indexOf(me);
        if (at >= 0) { failed.splice(at, 1); changed(); }
      };
    }, []);
    useEffect(() => { if (holding) void preload(); }, [holding]);
    if (holding) return hold(props);
    if (chosen.current?.attempt !== attempt) chosen.current = { attempt, component: ready ?? current };
    const Loaded = chosen.current.component;
    const onFailed = () => {
      // Quiet parts: the next mount tries a fresh import (this place stays empty).
      if (quiet) { if (current === Loaded) current = make(); return; }
      if (!failed.includes(self.current)) { failed.push(self.current); changed(); }
    };
    const onRetry = () => {
      current = make();
      failed.length = 0;
      for (const again of [...places]) again();
    };
    return <PartBoundary key={attempt} floating={floating} quiet={quiet} holder={!quiet && failed[0] === self.current} failures={failures}
      onClose={(props as { onClose?: () => void }).onClose} onFailed={onFailed} onRetry={onRetry} frame={frame ? (notice) => frame(props, notice) : undefined}>
      <Suspense fallback={hold ? hold(props) : wait ? wait(props) : null}><Loaded {...props} /></Suspense>
    </PartBoundary>;
  }
  return Object.assign(Part, { preload, useFailed, useSettled });
}

/**
 * Fetching ahead of need (H1): `warmLater` queues work for when the browser is idle, one task per idle
 * callback (never a long task of ours), from the moment Messages has painted (`startWarming`); with
 * Data Saver on nothing is fetched ahead. `onIntent` / `warmOn`: what an intent (a pointer on a row,
 * focus in a composer) fetches at once, registered by whoever owns those parts.
 */
const queue: (() => unknown)[] = [];
let warmingStarted = false;
let draining = false;
const saveData = () => Boolean((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
const attempt = (task: () => unknown) => { try { void task(); } catch { /* a failed fetch says so on first use */ } };
function drain() {
  if (draining || !queue.length || saveData()) return;
  draining = true;
  const run = () => { draining = false; attempt(queue.shift()!); drain(); };
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout: 2000 });
  else window.setTimeout(run, 50);
}
export function warmLater(...tasks: (() => unknown)[]) { queue.push(...tasks); if (warmingStarted) drain(); }
export function startWarming() { if (typeof window === "undefined" || warmingStarted) return; warmingStarted = true; drain(); }
const intents = new Map<string, (() => unknown)[]>();
export function onIntent(name: string, ...tasks: (() => unknown)[]) { intents.set(name, [...(intents.get(name) ?? []), ...tasks]); }
/** Runs an intent's fetches (each part fetches once: later calls cost nothing). */
export function warmOn(name: string) { for (const task of intents.get(name) ?? []) attempt(task); }

/** Fetches a part ahead of use, softly: a failure (offline, a release) never reloads the page; its first use says so. */
export const preloadPart = (hint: string, load: () => Promise<unknown>) => { void softImport(hint, load).catch(() => undefined); };

type BoundaryProps = { children: ReactNode; floating: boolean; quiet: boolean; holder: boolean; failures: number; onFailed: () => void; onRetry: () => void; onClose?: () => void; frame?: (notice: ReactNode) => ReactNode };

class PartBoundary extends Component<BoundaryProps, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  componentDidCatch(error: unknown, _info: ErrorInfo) {
    if (error instanceof PartLoadError) this.props.onFailed();
  }
  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    // A bug in the loaded part: on to the app's error boundary, never hidden here.
    if (!(error instanceof PartLoadError)) throw error;
    if (this.props.quiet || !this.props.holder) return null;
    const newer = buildWatch.getState().waiting !== null;
    const again = this.props.failures >= 2;
    const close = this.props.floating && this.props.onClose ? <button type="button" className="msg-button" onClick={this.props.onClose}>Close</button> : null;
    const words = newer ? `This part couldn't load. A newer version of ${appName()} is ready: reload from its notice.` : again ? "This part still couldn't load. Reloading the page usually fixes it." : "This part couldn't load.";
    const action = newer ? null : again
      ? <button type="button" className="msg-button" onClick={() => reloadPage()}>Reload</button>
      : <button type="button" className="msg-button" onClick={this.props.onRetry}>Retry</button>;
    const notice = <p className={`msg-part-failed${this.props.floating ? " msg-part-panel" : ""}`} role="alert"><span>{words}</span>{action}{close}</p>;
    return this.props.floating ? <div className="msg-part-floating">{notice}</div> : this.props.frame ? this.props.frame(notice) : notice;
  }
}
