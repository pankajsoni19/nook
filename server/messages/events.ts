import { changedRows, db, now } from "../db";
import { logger } from "../log";
import { MESSAGE_LIMITS, type MessageEventType } from "../../shared/messages";

/**
 * The Messages event log and its in-process hub (docs/plan/MESSAGES.md §5.4, D1505, D1507).
 *
 * Writes append `message_events` rows (ids only, never text, T769) inside their own transaction; after
 * the commit they call `wakeStreams()`, and every open stream reads the rows after its cursor and sends
 * the ones its person may read *now* (server/messages/stream.ts). Agents read the same log through
 * `list_message_events`. Rows older than 7 days are swept hourly by an unref'd timer.
 */

/** `detail`: a `block_action`'s button (`actionId` and the stored `value`, D1570); no other type carries one. */
export type EventInput = { channelId: string; type: MessageEventType; messageId?: string | null; actorId?: string | null; targetUserId?: string | null; detail?: Record<string, unknown> | null };

export type EventRow = { id: number; channel_id: string; type: MessageEventType; message_id: string | null; actor_id: string | null; target_user_id: string | null; created_at: string; detail_json?: string | null };

const insert = db.query("INSERT INTO message_events (channel_id, type, message_id, actor_id, target_user_id, created_at, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?)");

/** Every write's hook (outgoing webhooks, server/messages/outgoing.ts): called with the events a write appended, inside its transaction. */
let afterAppend: ((events: readonly EventInput[]) => void) | null = null;
export const setEventHook = (hook: typeof afterAppend) => { afterAppend = hook; };

/** Appends one event (call inside the write's transaction). */
export function appendEvent(event: EventInput, at = now()) {
  insert.run(event.channelId, event.type, event.messageId ?? null, event.actorId ?? null, event.targetUserId ?? null, at, event.detail ? JSON.stringify(event.detail) : null);
}

/** Appends a write's events and runs the hook (call inside the write's transaction). */
export function appendEvents(events: readonly EventInput[], at = now()) {
  for (const event of events) appendEvent(event, at);
  if (events.length) afterAppend?.(events);
}

/** The newest event id ever written (0 before the first), from AUTOINCREMENT's counter, so a swept log keeps it. */
export function lastEventId(): number {
  const row = db.query("SELECT seq FROM sqlite_sequence WHERE name = 'message_events'").get() as { seq: number } | null;
  return row?.seq ?? 0;
}

/** The oldest event id still in the log (lastEventId + 1 when it is empty). */
export function firstEventId(): number {
  const row = db.query("SELECT MIN(id) AS id FROM message_events").get() as { id: number | null };
  return row.id ?? lastEventId() + 1;
}

/**
 * Whether a client's cursor can resume: `ok`, or `reset` when it names an event this log never wrote
 * (newer than the newest) or rows after it were swept (older than the oldest kept).
 */
export function cursorState(after: number): "ok" | "reset" {
  if (!Number.isSafeInteger(after) || after < 0) return "reset";
  const last = lastEventId();
  if (after > last) return "reset";
  if (after < last && after < firstEventId() - 1) return "reset";
  return "ok";
}

// ---------------------------------------------------------------- the hub

type Wake = () => void;
const listeners = new Set<Wake>();

/** Subscribes a stream; returns its unsubscribe. */
export function subscribeStreams(wake: Wake) {
  listeners.add(wake);
  return () => { listeners.delete(wake); };
}

/** Wakes every open stream (call after the write commits). */
export function wakeStreams() {
  if (!listeners.size) return;
  queueMicrotask(() => { for (const wake of [...listeners]) wake(); });
}

export const openStreamCount = () => listeners.size;

/** Stream slots: per person and per instance (T770). */
const counts = new Map<string, number>();
export const STREAM_CAPS = { perUser: MESSAGE_LIMITS.streamsPerUser, perInstance: MESSAGE_LIMITS.streamsPerInstance };

/** Takes a slot for `userId`, or null when the person or the instance is full; returns its release. */
export function takeStreamSlot(userId: string): (() => void) | null {
  const keys = [`user:${userId}`, "instance"];
  const limits = [STREAM_CAPS.perUser, STREAM_CAPS.perInstance];
  if (keys.some((key, index) => (counts.get(key) ?? 0) >= limits[index]!)) return null;
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const key of keys) {
      const next = (counts.get(key) ?? 1) - 1;
      if (next <= 0) counts.delete(key);
      else counts.set(key, next);
    }
  };
}

/** Tests only: change the caps; returns a function that restores them. */
export function setStreamCapsForTests(patch: Partial<typeof STREAM_CAPS>) {
  const before = { ...STREAM_CAPS };
  Object.assign(STREAM_CAPS, patch);
  return () => { Object.assign(STREAM_CAPS, before); };
}

// ---------------------------------------------------------------- retention

const RETENTION_MS = MESSAGE_LIMITS.eventRetentionDays * 86_400_000;

/** Deletes events older than the retention (7 days); returns how many went. */
export function sweepMessageEvents(time = Date.now()) {
  return changedRows(db.query("DELETE FROM message_events WHERE created_at < ?"), new Date(time - RETENTION_MS).toISOString());
}

let sweeper: ReturnType<typeof setInterval> | null = null;

/** Starts the hourly sweep (once; unref'd so it never keeps the process alive). */
export function startEventSweeper() {
  if (sweeper) return;
  const log = logger("messages");
  const run = () => {
    try {
      const removed = sweepMessageEvents();
      if (removed) log.info("Message events swept", { removed });
    } catch (error) {
      log.error("Message event sweep failed", { err: error });
    }
  };
  sweeper = setInterval(run, 3_600_000);
  (sweeper as { unref?: () => void }).unref?.();
}
