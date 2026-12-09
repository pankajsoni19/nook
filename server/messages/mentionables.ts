/**
 * Who can be @-mentioned changed (MSG-F, T809). A process-wide counter, bumped when who may mention
 * which agent may have changed: an agent's sharing, an agent deleted, restored or renamed, Chat's roles,
 * a provider added, removed or switched to or from chat, a person's role or block. Each open Messages
 * stream sends one content-free `mentionables.changed` frame (no id, no names) when it sees a new value,
 * and the client refetches its mention list.
 *
 * Coalesced (review F, M2, D1603): the callers report only real changes, and the counter moves at most
 * once per `MENTIONABLES_COALESCE_MS` for the whole instance. A change inside the window schedules one
 * trailing bump at the window's end (later changes in the window join it), so the last change is never
 * lost and a burst of writes costs every stream at most two frames. The wake reaches the streams
 * directly (stream.ts): it does not mark them dirty, so they do not run their event-log query for it.
 *
 * Not written to the event log: the frame carries nothing a resume could miss (a client that was away
 * loads the list anew when it opens a conversation), and the post's own refusal stays the source of
 * truth. This module imports nothing, so the agents' write paths can call it without loading Messages;
 * the stream registers its waker when it loads.
 */
export const MENTIONABLES_COALESCE_MS = 5_000;

let version = 0;
let waker: (() => void) | null = null;
let windowMs = MENTIONABLES_COALESCE_MS;
let lastBumpAt = Number.NEGATIVE_INFINITY;
let trailing: ReturnType<typeof setTimeout> | null = null;

export const mentionablesVersion = () => version;
export const setMentionablesWaker = (wake: () => void) => { waker = wake; };

function bump() {
  version += 1;
  lastBumpAt = Date.now();
  waker?.();
}

export function mentionablesChanged() {
  // A trailing bump is due: this change rides on it (it fires after this call).
  if (trailing) return;
  const wait = lastBumpAt + windowMs - Date.now();
  if (wait <= 0) { bump(); return; }
  trailing = setTimeout(() => { trailing = null; bump(); }, wait);
  (trailing as { unref?: () => void }).unref?.();
}

/** Tests only: the coalescing window (0 = every change bumps at once); clears a pending bump now, and returns a restore that clears one too. */
export function setMentionablesWindowForTests(ms: number) {
  const before = windowMs;
  windowMs = ms;
  lastBumpAt = Number.NEGATIVE_INFINITY;
  // A trailing bump left pending by an earlier test file would swallow this file's first change.
  if (trailing) clearTimeout(trailing);
  trailing = null;
  return () => {
    if (trailing) clearTimeout(trailing);
    trailing = null;
    windowMs = before;
    lastBumpAt = Number.NEGATIVE_INFINITY;
  };
}
