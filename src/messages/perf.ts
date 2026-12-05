/**
 * Feel-budget instrumentation (docs/plan/MESSAGES.md §5.7, D1518): `performance.measure` entries a
 * browser trace or a QA script reads with a PerformanceObserver.
 *
 * - `msg:switch` click on a channel → its content painted (`detail.cached` says whether memory had it).
 * - `msg:send-echo` Enter (or Send) → the optimistic row committed.
 * - `msg:echo-ack` the optimistic row → the server's answer applied.
 */

const measure = (name: string, start: number, detail?: unknown) => {
  try { performance.measure(name, { start, end: performance.now(), ...(detail === undefined ? {} : { detail }) }); } catch { /* old browsers */ }
};

let pendingSwitch: { at: number; cached: boolean } | null = null;

export function beginSwitch(cached: boolean) {
  pendingSwitch = { at: performance.now(), cached };
}

/** The channel's content committed: measured at the next frame (painted). */
export function endSwitch() {
  const started = pendingSwitch;
  if (!started) return;
  pendingSwitch = null;
  requestAnimationFrame(() => measure("msg:switch", started.at, { cached: started.cached }));
}

let sendStartedAt: number | null = null;
const echoAt = new Map<string, number>();

/** Enter or Send pressed (the composer). */
export function beginSend() {
  sendStartedAt = performance.now();
}

/** An optimistic row mounted (PendingRow's layout effect). */
export function echoPainted(clientId: string) {
  if (echoAt.has(clientId)) return;
  const now = performance.now();
  echoAt.set(clientId, now);
  if (sendStartedAt !== null) measure("msg:send-echo", sendStartedAt);
  sendStartedAt = null;
}

/** The server acknowledged a send. */
export function acked(clientId: string) {
  const at = echoAt.get(clientId);
  if (at === undefined) return;
  echoAt.delete(clientId);
  measure("msg:echo-ack", at);
}
