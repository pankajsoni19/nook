import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppEnv } from "../auth";
import { db } from "../db";
import { keepRequestOpen, SSE_TIMING } from "../longRequests";
import { reactionAggregates } from "../reactions/service";
import { MESSAGE_LIMITS, type MessageEventData } from "../../shared/messages";
import { account } from "./access";
import { cursorState, lastEventId, subscribeStreams, takeStreamSlot, type EventRow } from "./events";
import { mentionablesVersion, setMentionablesWaker } from "./mentionables";
import { channelSummary, memberCount, memberView, messageRow, messageView, readUpdate } from "./service";

/**
 * `GET /api/messages/events` (docs/plan/MESSAGES.md §5.4, D1507, T763, T768, T770): one
 * `text/event-stream` per tab. The stream holds only a cursor; on every wake it reads the log rows after
 * it that concern the person **now** (channels they are a live member of, plus a `member.changed` about
 * themselves) and renders each frame for them when it is sent, so a removed member's next event simply
 * is not sent and a resume after removal replays nothing of that channel. Frames: `id`, `event`, `data`.
 * Resume: `Last-Event-ID` (EventSource) or `?after=`; a cursor the log no longer covers, or a gap of
 * more than 1,000 events, gets `event: reset` and the client refetches. `block_action` rows (a card
 * button click, D1570) are never sent here: they are for the card's author's keys (server/messages/keyFeed.ts).
 */

/** T809 (D1603): the open streams' wakers for `mentionables.changed`; a wake here runs no event-log query. */
const mentionablesWakers = new Set<() => void>();
setMentionablesWaker(() => { queueMicrotask(() => { for (const wake of [...mentionablesWakers]) wake(); }); });
/** Tests only: streams listening for `mentionables.changed`. */
export const mentionablesListenerCount = () => mentionablesWakers.size;

/** The rows after `after` that `userId` may receive now (membership checked in the query, at send time). */
const DELIVERABLE = `FROM message_events e WHERE e.id > $after AND e.type <> 'block_action' AND (
    (e.channel_id IN (SELECT cm.channel_id FROM channel_members cm JOIN channels c ON c.id = cm.channel_id AND c.deleted_at IS NULL WHERE cm.user_id = $userId)
      AND (e.type <> 'read.updated' OR e.target_user_id = $userId))
    OR (e.type = 'member.changed' AND e.target_user_id = $userId))`;

export function deliverableEvents(userId: string, after: number, limit: number): EventRow[] {
  queryProbe?.(userId, after);
  return db.query(`SELECT e.* ${DELIVERABLE} ORDER BY e.id LIMIT $limit`).all({ userId, after, limit }) as EventRow[];
}

/** Tests only: observe each stream query's cursor (null to stop). */
let queryProbe: ((userId: string, after: number) => void) | null = null;
export const setStreamQueryProbeForTests = (probe: typeof queryProbe) => { queryProbe = probe; };

/**
 * Whether more than `max` deliverable events follow `after`. A raw gap of `max` ids or fewer cannot
 * hold more, so only a longer one is counted, and the count stops at `max + 1`.
 */
function tooFarBehind(userId: string, after: number, max: number) {
  if (lastEventId() - after <= max) return false;
  const cap = max + 1;
  return (db.query(`SELECT COUNT(*) AS count FROM (SELECT 1 ${DELIVERABLE} LIMIT $cap)`).get({ userId, after, cap }) as { count: number }).count > max;
}

/** One event's payload for `userId`, built now (null: nothing to send). */
export function eventData(event: EventRow, userId: string): MessageEventData | null {
  const isMember = db.query("SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?").get(event.channel_id, userId) !== null;
  switch (event.type) {
    case "message.created": case "message.updated": case "message.deleted": case "thread.updated": {
      if (!isMember || !event.message_id) return null;
      const row = messageRow(event.message_id);
      const message = row && row.channel_id === event.channel_id ? messageView(row, userId) : undefined;
      if (!message && event.type !== "message.deleted") return null;
      return { type: event.type, channelId: event.channel_id, messageId: event.message_id, ...(message ? { message } : {}) } as MessageEventData;
    }
    case "reaction.changed": {
      if (!isMember || !event.message_id) return null;
      const row = messageRow(event.message_id);
      if (!row || row.channel_id !== event.channel_id) return null;
      return { type: "reaction.changed", channelId: event.channel_id, messageId: event.message_id, reactions: reactionAggregates("message", userId, [row.id]).get(row.id) ?? [] };
    }
    case "channel.created": case "channel.updated": {
      const channel = channelSummary(event.channel_id, userId);
      return channel ? { type: event.type, channelId: event.channel_id, channel } : null;
    }
    case "member.changed": {
      const target = event.target_user_id!;
      // Someone no longer in the channel learns only that they left it (T763): nothing else about it.
      // A channel moved to the Bin reads the same to every member (D1556): drop it from the list.
      const binned = (db.query("SELECT deleted_at FROM channels WHERE id = ?").get(event.channel_id) as { deleted_at: string | null } | null)?.deleted_at !== null;
      if (!isMember || binned) return target === userId ? { type: "member.changed", channelId: event.channel_id, userId, removed: true } : null;
      // Someone added (or who joined) gets the channel's summary, so their list gains it without a refetch.
      const channel = target === userId ? channelSummary(event.channel_id, userId) : null;
      return { type: "member.changed", channelId: event.channel_id, userId: target, member: memberView(event.channel_id, target), memberCount: memberCount(event.channel_id), ...(channel ? { channel } : {}) };
    }
    case "read.updated": {
      if (event.target_user_id !== userId) return null;
      return readUpdate(event.channel_id, userId, event.message_id);
    }
    // A card click is for the card's author's keys only (D1570, T787): never the web app's stream.
    case "block_action":
      return null;
  }
}

const frame = (id: number, type: string, data: unknown) => `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

export function eventStream(c: Context<AppEnv>) {
  const userId = c.get("user").id;
  const headerCursor = c.req.header("Last-Event-ID");
  const raw = headerCursor ?? c.req.query("after");
  const start = raw === undefined || raw === "" ? null : /^\d{1,15}$/.test(raw) ? Number(raw) : -1;
  const release = takeStreamSlot(userId);
  if (!release) {
    c.header("Retry-After", "5");
    return c.json({ error: "Too many open message streams; close another tab", code: "TOO_MANY_STREAMS", retryAfter: 5 }, 429);
  }
  c.header("X-Accel-Buffering", "no");
  keepRequestOpen(c.req.raw);
  const response = streamSSE(c, async (stream) => {
    let wake: (() => void) | null = null;
    let dirty = true;
    const unsubscribe = subscribeStreams(() => { dirty = true; wake?.(); });
    const onMentionables = () => { wake?.(); };
    mentionablesWakers.add(onMentionables);
    const { pingMs, accessCheckMs } = SSE_TIMING;
    const tick = setInterval(() => { wake?.(); }, Math.min(pingMs, accessCheckMs));
    stream.onAbort(() => { wake?.(); });
    let lastPing = Date.now();
    let lastCheck = Date.now();
    const reset = async () => {
      cursor = lastEventId();
      await stream.write(frame(cursor, "reset", { lastEventId: cursor }));
    };
    let cursor = start ?? lastEventId();
    let mentionables = mentionablesVersion();
    try {
      await stream.write(": open\n\n");
      if (start !== null && (cursorState(start) === "reset" || tooFarBehind(userId, start, MESSAGE_LIMITS.replayMax))) await reset();
      for (;;) {
        if (stream.aborted) break;
        if (Date.now() - lastCheck >= accessCheckMs) {
          lastCheck = Date.now();
          // A blocked person's stream ends (their sessions end too).
          const user = account(userId);
          if (!user || user.disabled_at !== null) { await stream.write("event: gone\ndata: {}\n\n"); break; }
        }
        if (dirty) {
          dirty = false;
          for (;;) {
            // The newest id before the query: a short page means nothing up to it is (or will be) for
            // this person, so the cursor moves past it and an idle stream never rescans other channels' rows.
            const head = lastEventId();
            const rows = deliverableEvents(userId, cursor, 200);
            for (const row of rows) {
              cursor = row.id;
              const data = eventData(row, userId);
              if (data) await stream.write(frame(row.id, row.type, data));
            }
            if (rows.length < 200) { cursor = Math.max(cursor, head); break; }
            if (stream.aborted) break;
          }
          continue;
        }
        // T809: one content-free frame however many changes came together (no id: not a log row).
        if (mentionables !== mentionablesVersion()) {
          mentionables = mentionablesVersion();
          await stream.write("event: mentionables.changed\ndata: {}\n\n");
          continue;
        }
        if (Date.now() - lastPing >= pingMs) { lastPing = Date.now(); await stream.write(": ping\n\n"); }
        // A write that landed during the ping must not wait for the next wake.
        if (dirty || mentionables !== mentionablesVersion()) continue;
        await new Promise<void>((resolve) => { wake = resolve; });
        wake = null;
      }
    } finally {
      clearInterval(tick);
      unsubscribe();
      mentionablesWakers.delete(onMentionables);
      release();
    }
  }, async () => { release(); });
  response.headers.set("Cache-Control", "no-store");
  return response;
}
