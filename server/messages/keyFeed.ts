import { config } from "../config";
import { db } from "../db";
import { countKeyUsage, isKeyDenial, resolveKeyActor, type KeyActor } from "../apiKeys";
import { keyReach } from "../keyResources";
import { keepRequestOpen, SSE_TIMING } from "../longRequests";
import { mcpResponse } from "../mcp";
import { consumeMcpLimits } from "../mcpRateLimit";
import { hasAnyScope } from "../mcpScopes";
import { McpToolError, type McpKeyContext } from "../mcpToolKit";
import { MESSAGE_EVENT_TYPES, MESSAGE_LIMITS, type MessageEventType, type MessageView } from "../../shared/messages";
import { channelLevel, channelRow, keyReachesKind, levelAtLeast, memberChannelSql, ownerKindOf, type ChannelRow } from "./access";
import { firstEventId, lastEventId, subscribeStreams, type EventRow } from "./events";
import { memberCount, messageRow, messageView } from "./service";

/**
 * What a key reaches in Messages and the agents' event feed (docs/plan/MESSAGES.md §5.5, §9.2, D1505,
 * D1572, D1573, T766, T787, T789), shared by the MCP / REST tools (mcp.ts) and the key stream
 * `GET /api/v1/messages/events` (wired in server/restV1.ts).
 *
 * - Reach: conversations the key's owner is a live member of, within the grant; DMs only when named,
 *   except an integration's own 1:1 DMs under a grant for every conversation (D1573).
 * - The feed: the `message_events` log after a cursor, resolved now under that reach. `block_action`
 *   rows (a card click, D1570) go only to keys whose owner is the card's author (the row's addressee)
 *   and that still reach the conversation.
 * - Held open (D1572): `list_message_events({wait})` returns as soon as an event the key may see
 *   arrives, or empty at the timeout; the stream sends each event as a frame. Both re-check the key
 *   (revoked, paused, expired, policy, scope) on every wake and at least every 15 s, and take a slot
 *   of their own pool (2 per key, 100 per instance), never a tool-call or browser-stream slot.
 */

export const url = (href: string) => `${config.appOrigin}${href}`;

/**
 * Whether the key's grant (messages:read, which write implies) reaches this conversation: a grant for
 * every channel covers channels; a DM or group DM only when the grant names it (D1537, T772); an
 * integration's own DM under a grant for every conversation (D1573).
 */
export function reaches(key: McpKeyContext, channel: Pick<ChannelRow, "id" | "kind">) {
  const reach = keyReach(key, "messages:read");
  if (reach === null) return false;
  return keyReachesKind(channel.kind, reach === "all" ? "all" : reach.kinds.get("channel") ?? new Set<string>(), channel.id, ownerKindOf(key.userId));
}

/** SQL (alias `c`, binds `$ids` and `$userId`): member conversations within the grant; DMs only when named, or an integration's own DM under an all-conversations grant. */
export const KEY_REACH_SQL = `(${memberChannelSql("c")} AND ($ids IS NULL OR c.id IN (SELECT value FROM json_each($ids)))
  AND (c.kind NOT IN ('dm','group_dm') OR ($ids IS NOT NULL AND c.id IN (SELECT value FROM json_each($ids)))
    OR (c.kind = 'dm' AND $ids IS NULL AND EXISTS (SELECT 1 FROM users ku WHERE ku.id = $userId AND ku.kind = 'service'))))`;

/** The ids of channels the grant names, or null for every channel. */
export function grantIds(key: McpKeyContext): string[] | null {
  const reach = keyReach(key, "messages:read");
  if (reach === "all") return null;
  return [...(reach?.kinds.get("channel") ?? [])];
}

/** A live channel the key's owner is a member of, inside the key's grant (handlers re-check after runTool's anchors). */
export function memberChannel(ref: string, key: McpKeyContext): ChannelRow {
  const channel = channelRow(ref);
  if (!channel || !levelAtLeast(channelLevel(channel, key.userId), "post") || !reaches(key, channel)) throw new McpToolError("NOT_FOUND", "Channel not found");
  return channel;
}

/** The agent-facing shape of a message (plan §5.5). */
export const agentMessage = (message: MessageView) => ({
  id: message.id, seq: message.seq, channelId: message.channelId, threadRootId: message.threadRootId, broadcast: message.broadcast, kind: message.kind,
  author: message.author ? { id: message.author.id, name: message.author.name, kind: message.author.kind, ...(message.author.kind === "agent" ? { runBy: message.author.runBy?.name ?? null } : {}) } : null, via: message.via,
  // MSG-E (D1586): an agent's answer says where it stands (running, done, failed with a code, cancelled). Keys never get link previews (D1587).
  ...(message.agent ? { agent: { state: message.agent.state, ...(message.agent.error ? { error: message.agent.error } : {}) } } : {}),
  text: message.text, markdown: message.markdown, blocks: message.blocks, system: message.system ? { type: message.system.type, actor: message.system.actor?.name ?? null, users: message.system.users.map((user) => user.name), from: message.system.from, to: message.system.to } : null,
  createdAt: message.createdAt, editedAt: message.editedAt, updatedAt: message.updatedAt, deleted: message.deleted, replyCount: message.replyCount, lastReplyAt: message.lastReplyAt,
  reactions: message.reactions.map((reaction) => ({ emoji: reaction.emoji, count: reaction.count, reacted: reaction.reacted })), url: url(message.href),
  // MSG-C (D1553–D1555): files (read their text with read_attachment_text, hostKind "message"), the pin, a forward's snapshot.
  files: message.files.map((file) => file.removed ? { id: file.id, removed: true } : { id: file.id, name: file.name, mime: file.mime, size: file.size, width: file.width, height: file.height, url: url(file.url!) }),
  pinned: message.pinned ? { by: message.pinned.by?.name ?? null, at: message.pinned.at } : null,
  forward: message.forward ? {
    author: message.forward.author, createdAt: message.forward.createdAt, text: message.forward.text, markdown: message.forward.markdown, blocks: message.forward.blocks,
    source: { kind: message.forward.source.kind, ...(message.forward.source.name ? { name: message.forward.source.name } : {}), ...(message.forward.source.href ? { url: url(message.forward.source.href) } : {}) },
    files: message.forward.files
  } : null
});

// ---------------------------------------------------------------- the feed

export type FeedQuery = { after: number; channelId: string | null; types: readonly string[] | null; limit: number };
export type FeedPage = { events: NonNullable<ReturnType<typeof eventForKey>>[]; nextCursor: string; hasMore: boolean };

/** Whether a cursor names an event the log no longer covers (or never wrote). */
export function cursorExpired(after: number) {
  const last = lastEventId();
  return after > last || (after < last && after < firstEventId() - 1);
}

/** The rows after `after` (up to `last`) this key may see now. */
export function feedRows(key: McpKeyContext, query: FeedQuery, last: number): EventRow[] {
  const ids = grantIds(key);
  return db.query(`SELECT e.* FROM message_events e JOIN channels c ON c.id = e.channel_id
    WHERE e.id > $after AND e.id <= $last AND ($channelId IS NULL OR e.channel_id = $channelId)
      AND ($types IS NULL OR e.type IN (SELECT value FROM json_each($types)))
      AND (${KEY_REACH_SQL} OR (e.type = 'member.changed' AND e.target_user_id = $userId
        AND ($ids IS NULL OR e.channel_id IN (SELECT value FROM json_each($ids))) AND (c.kind NOT IN ('dm','group_dm') OR $ids IS NOT NULL)))
      AND (e.type <> 'read.updated' OR e.target_user_id = $userId)
      AND (e.type <> 'block_action' OR (e.target_user_id = $userId AND ${KEY_REACH_SQL}))
    ORDER BY e.id LIMIT $limit`).all({
      after: query.after, last, userId: key.userId, channelId: query.channelId, ids: ids === null ? null : JSON.stringify(ids),
      types: query.types ? JSON.stringify(query.types) : null, limit: query.limit + 1
    }) as EventRow[];
}

/** One page of the feed, resolved now (the tool's answer without waiting). */
export function feedPage(key: McpKeyContext, query: FeedQuery): FeedPage {
  const last = lastEventId();
  const rows = feedRows(key, query, last);
  const page = rows.slice(0, query.limit);
  const hasMore = rows.length > query.limit;
  return { events: page.flatMap((row) => eventForKey(row, key) ?? []), nextCursor: String(hasMore ? page.at(-1)!.id : Math.max(query.after, last)), hasMore };
}

const parseDetail = (value: string | null | undefined): { actionId?: unknown; value?: unknown } => {
  try { return value ? JSON.parse(value) as { actionId?: unknown; value?: unknown } : {}; } catch { return {}; }
};

/**
 * One event as an agent reads it, resolved now under the key's reach (T766); null when the key's grant
 * no longer reaches the conversation (a grant narrowed since the rows were selected, review MSG-D M3),
 * so the row filter and this agree.
 */
export function eventForKey(row: EventRow, key: McpKeyContext) {
  const channel = db.query("SELECT id, kind FROM channels WHERE id = ?").get(row.channel_id) as Pick<ChannelRow, "id" | "kind"> | null;
  if (!channel || !reaches(key, channel)) return null;
  const base = { id: String(row.id), type: row.type, channelId: row.channel_id, at: row.created_at };
  const member = db.query("SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?").get(row.channel_id, key.userId) !== null;
  if (!member) return { ...base, removed: true };
  if (row.type === "block_action") {
    // A card click (D1570): the button as stored when it was clicked, and who clicked it.
    const detail = parseDetail(row.detail_json);
    const message = row.message_id ? messageRow(row.message_id) : null;
    const clicker = row.actor_id ? db.query("SELECT id, display_name FROM users WHERE id = ?").get(row.actor_id) as { id: string; display_name: string } | null : null;
    return {
      ...base, messageId: row.message_id, threadRootId: message && message.channel_id === row.channel_id ? message.thread_root_id : null,
      actionId: typeof detail.actionId === "string" ? detail.actionId : "", value: typeof detail.value === "string" ? detail.value : "",
      user: clicker ? { id: clicker.id, name: clicker.display_name } : null
    };
  }
  if (row.message_id && row.type !== "reaction.changed") {
    const message = messageRow(row.message_id);
    return { ...base, messageId: row.message_id, message: message && message.channel_id === row.channel_id ? agentMessage(messageView(message, key.userId, { previews: false })) : null };
  }
  if (row.type === "reaction.changed") return { ...base, messageId: row.message_id };
  if (row.type === "member.changed") return { ...base, userId: row.target_user_id, memberCount: memberCount(row.channel_id) };
  return base;
}

// ---------------------------------------------------------------- slots and the live key

/**
 * One `wait` second in milliseconds (tests shorten it), and how long a stream may sit with frames
 * nobody reads before it is closed and its slot given back (the safety net under abort and cancel).
 */
export const FEED_TIMING = { secondMs: 1000, stallMs: 60_000 };
export function setFeedTimingForTests(patch: Partial<typeof FEED_TIMING>) {
  const before = { ...FEED_TIMING };
  Object.assign(FEED_TIMING, patch);
  return () => { Object.assign(FEED_TIMING, before); };
}

export const FEED_CAPS = { perKey: MESSAGE_LIMITS.feedSlotsPerKey, perInstance: MESSAGE_LIMITS.feedSlotsPerInstance };
const slots = new Map<string, number>();
/** Takes a held-feed slot (long-poll or stream) for the key, or null when the key or the instance is full; returns its release. */
export function takeFeedSlot(keyId: string): (() => void) | null {
  const names = [`key:${keyId}`, "instance"];
  const limits = [FEED_CAPS.perKey, FEED_CAPS.perInstance];
  if (names.some((name, index) => (slots.get(name) ?? 0) >= limits[index]!)) return null;
  for (const name of names) slots.set(name, (slots.get(name) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const name of names) {
      const next = (slots.get(name) ?? 1) - 1;
      if (next <= 0) slots.delete(name);
      else slots.set(name, next);
    }
  };
}
export const openFeedSlots = (keyId?: string) => slots.get(keyId ? `key:${keyId}` : "instance") ?? 0;
/** Tests only. */
export function setFeedCapsForTests(patch: Partial<typeof FEED_CAPS>) {
  const before = { ...FEED_CAPS };
  Object.assign(FEED_CAPS, patch);
  return () => { Object.assign(FEED_CAPS, before); };
}

/** The key as it stands now (revoked, paused, expired, policy, scope), as a tool context, or null when it may no longer read messages. */
export function liveFeedKey(keyId: string, surface: "mcp" | "rest"): (McpKeyContext & { limits: KeyActor["limits"] }) | null {
  const actor = resolveKeyActor(keyId, surface);
  if (isKeyDenial(actor) || actor.kind === "vault" || !hasAnyScope(actor.scopes, ["messages:read"])) return null;
  if (keyReach({ keyId: actor.keyId, userId: actor.userId, name: actor.name, scopes: actor.scopes, grants: actor.grants }, "messages:read") === null) return null;
  return { keyId: actor.keyId, userId: actor.userId, name: actor.name, scopes: actor.scopes, grants: actor.grants, limits: actor.limits };
}

/**
 * `list_message_events({wait})` (D1572): the page now when it has events or `waitSeconds` is 0; else
 * holds (one slot of the key's feed pool) until an event this key may see is written, the key stops
 * being valid, or the time is up (an empty page with the same cursor).
 */
export async function waitForFeed(key: McpKeyContext, query: FeedQuery, waitSeconds: number, surface: "mcp" | "rest"): Promise<FeedPage> {
  const first = feedPage(key, query);
  if (first.events.length || waitSeconds <= 0) return first;
  const release = takeFeedSlot(key.keyId);
  if (!release) throw new McpToolError("RATE_LIMITED", `At most ${FEED_CAPS.perKey} feed waits or streams are open per key; try again shortly`, { retryAfterSeconds: 5 });
  let wake: (() => void) | null = null;
  const unsubscribe = subscribeStreams(() => wake?.());
  const deadline = Date.now() + Math.min(waitSeconds, MESSAGE_LIMITS.feedWaitMaxSeconds) * FEED_TIMING.secondMs;
  let current = key;
  let page = first;
  try {
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, Math.min(left, SSE_TIMING.accessCheckMs));
      });
      clearTimeout(timer);
      wake = null;
      const live = liveFeedKey(key.keyId, surface);
      if (!live || live.userId !== key.userId) return { events: [], nextCursor: first.nextCursor, hasMore: false };
      current = live;
      if (query.channelId) {
        const channel = channelRow(query.channelId);
        if (!channel || !levelAtLeast(channelLevel(channel, current.userId), "post") || !reaches(current, channel)) return { events: [], nextCursor: first.nextCursor, hasMore: false };
      }
      page = feedPage(current, { ...query, after: Number(first.nextCursor) });
      if (page.events.length) return page;
    }
    return { events: [], nextCursor: page.nextCursor, hasMore: false };
  } finally {
    unsubscribe();
    release();
  }
}

// ---------------------------------------------------------------- the key stream (GET /api/v1/messages/events)

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  mcpResponse(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...headers } });
const refuse = (status: number, error: string, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) => json(status, { error, code, ...extra }, headers);
const frame = (id: number, type: string, data: unknown) => `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

/**
 * `GET /api/v1/messages/events?cursor=&types=&channelId=` (D1572): the feed as `text/event-stream` for a
 * Bearer key with `messages:read` (restV1.ts has authenticated it). Frames `id: <cursor>`,
 * `event: <type>`, `data: <the tool's event>`; `: ping` keep-alives; `event: reset` when the cursor
 * expired (resume from the frame's `cursor`); a last `event: gone` when the key stops being valid (or,
 * with `channelId`, stops reaching that conversation). Resume with `?cursor=` or `Last-Event-ID`.
 */
export function handleMessagesFeedStream(request: Request, requestUrl: URL, auth: { id: string; actor: KeyActor }): Response {
  const keyId = auth.id;
  const opened = liveFeedKey(keyId, "rest");
  if (!opened) {
    countKeyUsage(keyId, "denied", "rest");
    return refuse(403, "This API key does not have the messages:read scope", "SCOPE_REQUIRED");
  }
  const retryAfter = consumeMcpLimits({ keyId, userId: opened.userId, limits: opened.limits, surface: "rest" }, ["call"]);
  countKeyUsage(keyId, retryAfter ? "denied" : "call", "rest");
  if (retryAfter) return refuse(429, "Too many requests for this API key. Try again later.", "RATE_LIMITED", { retryAfterSeconds: retryAfter }, { "Retry-After": String(retryAfter) });
  const raw = request.headers.get("Last-Event-ID") ?? requestUrl.searchParams.get("cursor");
  if (raw !== null && raw !== "" && !/^\d{1,15}$/.test(raw)) return refuse(400, "cursor must be an event id from this feed", "INVALID");
  const typesRaw = requestUrl.searchParams.get("types");
  const types = typesRaw ? [...new Set(typesRaw.split(",").map((value) => value.trim()).filter(Boolean))] : null;
  if (types && (!types.length || types.some((type) => !(MESSAGE_EVENT_TYPES as readonly string[]).includes(type)))) return refuse(400, `types takes ${MESSAGE_EVENT_TYPES.join(", ")}`, "INVALID");
  const channelRef = requestUrl.searchParams.get("channelId");
  let channelId: string | null = null;
  if (channelRef) {
    try {
      channelId = memberChannel(channelRef, opened).id;
    } catch {
      return refuse(404, "Not found", "NOT_FOUND");
    }
  }
  const release = takeFeedSlot(keyId);
  if (!release) return refuse(429, `At most ${FEED_CAPS.perKey} feed streams or waits are open per key (and ${FEED_CAPS.perInstance} per Nook)`, "TOO_MANY_STREAMS", { retryAfterSeconds: 5 }, { "Retry-After": "5" });
  keepRequestOpen(request);
  const start = raw === null || raw === "" ? null : Number(raw);
  const encoder = new TextEncoder();
  let stop: (() => void) | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let wake: (() => void) | null = null;
      let dirty = true;
      const unsubscribe = subscribeStreams(() => { dirty = true; wake?.(); });
      const close = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        release();
        wake?.();
        try { controller.close(); } catch { /* already closed */ }
      };
      stop = close;
      /** The buffer's room just after our last write: more room since means the consumer read (progress). */
      let roomAfterWrite: number | null = null;
      const write = (text: string) => {
        if (closed) return;
        try { controller.enqueue(encoder.encode(text)); } catch { close(); }
        roomAfterWrite = controller.desiredSize;
      };
      let key = opened;
      /** The key and (with channelId) its reach now; false ends the stream with `gone`. */
      const recheck = () => {
        const live = liveFeedKey(keyId, "rest");
        if (!live || live.userId !== opened.userId) return false;
        if (channelId) {
          const channel = channelRow(channelId);
          if (!channel || !levelAtLeast(channelLevel(channel, live.userId), "post") || !reaches(live, channel)) return false;
        }
        key = live;
        return true;
      };
      const gone = () => { write("event: gone\ndata: {}\n\n"); close(); };
      // The client went away: the slot goes back at once, whether or not `cancel` runs (review MSG-D M2).
      if (request.signal.aborted) close();
      else request.signal.addEventListener("abort", close, { once: true });
      /**
       * Frames queued and nothing read since this time (null: the consumer keeps up). Progress, not
       * emptiness (review MSG-D B12): a slow consumer that drains some of the buffer restarts the clock.
       */
      let stalledSince: number | null = null;
      const stalled = () => {
        const room = controller.desiredSize;
        if (room === null || room > 0) { stalledSince = null; return false; }
        if (roomAfterWrite !== null && room > roomAfterWrite) { roomAfterWrite = room; stalledSince = Date.now(); return false; }
        stalledSince ??= Date.now();
        return Date.now() - stalledSince >= FEED_TIMING.stallMs;
      };
      void (async () => {
        let cursor = start ?? lastEventId();
        let lastPing = Date.now();
        let lastCheck = Date.now();
        write(": open\n\n");
        if (start !== null && cursorExpired(start)) {
          cursor = lastEventId();
          write(frame(cursor, "reset", { cursor: String(cursor) }));
        }
        try {
          while (!closed) {
            if (Date.now() - lastCheck >= SSE_TIMING.accessCheckMs) {
              lastCheck = Date.now();
              if (!recheck()) { gone(); break; }
            }
            // Nobody reading (the buffer has not drained for FEED_TIMING.stallMs): the slot goes back (review MSG-D M2).
            if (stalled()) { close(); break; }
            if (dirty) {
              dirty = false;
              for (;;) {
                // The live key BEFORE the rows are chosen (review MSG-D M3): a grant narrowed since the last check selects nothing outside it.
                if (!recheck()) { gone(); break; }
                const head = lastEventId();
                const rows = feedRows(key, { after: cursor, channelId, types, limit: 200 }, head);
                const page = rows.slice(0, 200);
                for (const row of page) {
                  // The key before every frame (T789): a revoked, paused or expired key gets nothing more.
                  if (!recheck()) { gone(); break; }
                  cursor = row.id;
                  const event = eventForKey(row, key);
                  if (event) write(frame(row.id, row.type as MessageEventType, event));
                }
                if (closed) break;
                if (rows.length <= 200) { cursor = Math.max(cursor, head); break; }
              }
              continue;
            }
            if (Date.now() - lastPing >= SSE_TIMING.pingMs) { lastPing = Date.now(); write(": ping\n\n"); }
            if (dirty || closed) continue;
            let timer: ReturnType<typeof setTimeout> | undefined;
            await new Promise<void>((resolve) => {
              wake = resolve;
              timer = setTimeout(resolve, Math.max(10, Math.min(SSE_TIMING.pingMs, SSE_TIMING.accessCheckMs)));
            });
            clearTimeout(timer);
            wake = null;
          }
        } catch {
          close();
        }
      })();
    },
    cancel() {
      stop?.();
    }
  });
  return mcpResponse(stream, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" } });
}
