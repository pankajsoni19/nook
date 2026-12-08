import { Component, lazy, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { softImport } from "../chunkReload";

/**
 * MSG-E (D1588): a part of Messages that loads on first use (a dialog, a view, card buttons, an agent's
 * row, link previews). When its code fails to load (offline, or a release replaced the chunk), the
 * place says "This part couldn't load." with Retry, which imports it again; never a crash to the app's
 * error boundary, never a reload. The import is a soft one (chunkReload's `softImport`): the failure is
 * still reported, so after a release the app's new-version notice offers the reload as everywhere else.
 * `hint`: a word of the chunk's file name. `floating`: the part is a dialog, so the notice floats at
 * the bottom of the screen (with Close when the part has an `onClose`).
 */
export function lazyPart<P extends object>(hint: string, load: () => Promise<ComponentType<P>>, floating = false): ComponentType<P> {
  const make = () => lazy(() => softImport(hint, load).then((component) => ({ default: component })));
  let current = make();
  // Retry in one place tries again everywhere this part failed (every row's previews, say).
  const places = new Set<() => void>();
  function Part(props: P) {
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      const again = () => setAttempt((value) => value + 1);
      places.add(again);
      return () => { places.delete(again); };
    }, []);
    const Loaded = current;
    return <PartBoundary key={attempt} floating={floating} onClose={(props as { onClose?: () => void }).onClose}
      onRetry={() => { current = make(); for (const again of [...places]) again(); }}><Loaded {...props} /></PartBoundary>;
  }
  return Part;
}

/** Fetches a part ahead of use, softly: a failure (offline, a release) never reloads the page; its first use says so with Retry. */
export const preloadPart = (hint: string, load: () => Promise<unknown>) => { void softImport(hint, load).catch(() => undefined); };

type BoundaryProps = { children: ReactNode; floating: boolean; onRetry: () => void; onClose?: () => void };

class PartBoundary extends Component<BoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <p className={`msg-part-failed${this.props.floating ? " msg-part-floating" : ""}`} role="alert">
      <span>This part couldn't load.</span>
      <button type="button" className="msg-button" onClick={this.props.onRetry}>Retry</button>
      {this.props.floating && this.props.onClose && <button type="button" className="msg-button" onClick={this.props.onClose}>Close</button>}
    </p>;
  }
}
