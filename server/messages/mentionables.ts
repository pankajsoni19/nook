/**
 * Who can be @-mentioned changed (MSG-F, T809). A process-wide counter, bumped when who may mention
 * which agent may have changed: an agent's sharing, an agent deleted, Chat's roles, a provider added or
 * removed. Each open Messages stream sends one content-free `mentionables.changed` frame (no id, no
 * names) when it sees a new value, and the client refetches its mention list.
 *
 * Not written to the event log: the frame carries nothing a resume could miss (a client that was away
 * loads the list anew when it opens a conversation), and the post's own refusal stays the source of
 * truth. This module imports nothing, so the agents' write paths can call it without loading Messages;
 * the stream registers its waker when it loads.
 */
let version = 0;
let waker: (() => void) | null = null;

export const mentionablesVersion = () => version;
export const setMentionablesWaker = (wake: () => void) => { waker = wake; };
export function mentionablesChanged() {
  version += 1;
  waker?.();
}
