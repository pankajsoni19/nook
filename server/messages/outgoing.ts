import { config } from "../config";
import { db, now } from "../db";
import { messagePath, threadPath } from "../../shared/messages";
import type { OutgoingEvent, OutgoingPayload } from "../../shared/messageWebhooks";
import type { ChannelRow } from "./access";
import { setEventHook, type EventInput } from "./events";
import { filesOf } from "./files";
import { keyNames, messageRow, type MessageRow } from "./service";
import { eventsOf, kickDispatch, urlHash, wordsOf, type WebhookRow } from "./webhooks";
import { agentAuthors, isAgentReply } from "./agentState";
import { ACTIVE_WEBHOOK_SQL, webhookSwitch } from "./webhookState";

/**
 * Outgoing webhooks' outbox (docs/plan/MESSAGES.md §9.4, D1575, T793, T795): every Messages write's
 * events pass here inside the write's transaction (events.ts `setEventHook`), so a delivery is queued
 * exactly when its message change commits, and never otherwise.
 *
 * - Only `message.created`, `message.updated` and `message.deleted`, only in channels (never DMs), only
 *   while the admin switch is on and the webhook works (not paused or revoked, creator live, channel
 *   live and not archived), only the events and words the webhook asked for.
 * - Never a system row, and never a message an incoming webhook posted (the loop guard, T795).
 * - A delete is sent (ids only) to a webhook that may have received that message (a delivery being
 *   sent, sent, or attempted, in the 7-day log), so word filters and the loop guard hold for deletes
 *   too. A delete also drops the message's queued deliveries and wipes all its stored payloads; an
 *   edit refreshes its queued ones (review MSG-D M4).
 * - The payload is at most 128 KiB: text and Markdown are cut (and `truncated: true`), blocks dropped if needed.
 */

const PAYLOAD_MAX_BYTES = 131_072;
const encoder = new TextEncoder();
const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Whether the text holds any of the words (case-insensitive, whole words). */
export function matchesWords(text: string, words: readonly string[]) {
  if (!words.length) return true;
  const lower = text.toLowerCase();
  return words.some((word) => new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRegex(word.toLowerCase())}($|[^\\p{L}\\p{N}_])`, "u").test(lower));
}

function messagePayload(type: OutgoingEvent, row: MessageRow, channel: ChannelRow, at: string): OutgoingPayload {
  const base = { id: channel.id, name: channel.name ?? "", kind: channel.kind as "public" | "private" };
  if (type === "message.deleted") return { type, timestamp: at, data: { channel: base, message: { id: row.id, threadRootId: row.thread_root_id } } };
  const author = row.author_user_id ? db.query("SELECT id, display_name, kind FROM users WHERE id = ?").get(row.author_user_id) as { id: string; display_name: string; kind: string } | null : null;
  // MSG-E (D1586): an agent's answer is marked as the agent's, with who ran it.
  const agent = isAgentReply(row) ? agentAuthors([row]).get(row.id) ?? null : null;
  const via = row.via_key_id ? keyNames([row.via_key_id]).get(row.via_key_id) ?? "API key" : null;
  const files = (filesOf([row.id]).get(row.id) ?? []).filter((file) => !file.removed && file.name).map((file) => ({ name: file.name!, mime: file.mime, size: file.size }));
  const href = row.thread_root_id ? threadPath(channel.name, channel.short_id, row.thread_root_id) : messagePath(channel.name, channel.short_id, row.id);
  let blocks: unknown[] | null = null;
  try { blocks = row.blocks_json ? JSON.parse(row.blocks_json) as unknown[] : null; } catch { blocks = null; }
  const payload: OutgoingPayload = {
    type, timestamp: at,
    data: {
      channel: base,
      message: {
        id: row.id, threadRootId: row.thread_root_id,
        author: author ? { id: author.id, name: author.display_name, kind: author.kind === "service" ? "integration" : "person" }
          : agent ? { id: agent.id || null, name: agent.name, kind: "agent", runBy: agent.runBy ?? null } : null,
        via, text: row.text_fallback, markdown: row.body_md, blocks, files, createdAt: row.created_at, editedAt: row.edited_at, url: `${config.appOrigin}${href}`
      }
    }
  };
  if (size(payload) <= PAYLOAD_MAX_BYTES) return payload;
  const message = payload.data.message!;
  message.truncated = true;
  message.text = (message.text ?? "").slice(0, 16_000);
  message.markdown = (message.markdown ?? "").slice(0, 16_000);
  if (size(payload) > PAYLOAD_MAX_BYTES) message.blocks = null;
  return payload;
}

const insert = db.query("INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, message_id, payload, next_at, created_at, url_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
/** MSG-E: whether the webhook already has an agent's answer queued or sent (it goes out once). */
const sentAnswer = db.query("SELECT 1 FROM message_webhook_deliveries WHERE webhook_id = ? AND message_id = ? AND event_type = 'message.created' LIMIT 1");
/** Whether the webhook may have received the message: a send under way or done, or an attempt made (a time-out may still have arrived). */
const sentBefore = db.query("SELECT 1 FROM message_webhook_deliveries WHERE webhook_id = ? AND message_id = ? AND event_type <> 'message.deleted' AND (status IN ('sending','sent') OR attempts > 0) LIMIT 1");

/**
 * A deleted message's content goes nowhere more (review MSG-D M4, T796): its queued `message.created`
 * and `message.updated` deliveries (of every webhook, paused ones included) are dropped unsent
 * (`failed`, `message_deleted`), and the stored payloads of all of them are wiped (the log rows stay:
 * time, type, status). Send again then answers DELIVERY_EXPIRED.
 */
const wipeDeleted = db.query(`UPDATE message_webhook_deliveries SET
    status = CASE WHEN status = 'queued' THEN 'failed' ELSE status END,
    error_code = CASE WHEN status = 'queued' THEN 'message_deleted' ELSE error_code END,
    payload = '{}'
  WHERE message_id = ? AND event_type IN ('message.created','message.updated') AND (payload <> '{}' OR status = 'queued')`);
const queuedOf = db.query(`SELECT d.id, d.event_type, d.payload, w.words_json FROM message_webhook_deliveries d JOIN message_webhooks w ON w.id = d.webhook_id
  WHERE d.message_id = ? AND d.status = 'queued' AND d.event_type IN ('message.created','message.updated')`);

/**
 * An edited message: its queued, unsent deliveries carry the current content from now on (paused
 * webhooks' included), so stale text never leaves after an edit; one whose words no longer match is
 * dropped (`failed`, `superseded`).
 */
function refreshQueued(row: MessageRow, channel: ChannelRow) {
  const queued = queuedOf.all(row.id) as Array<{ id: string; event_type: OutgoingEvent; payload: string; words_json: string }>;
  for (const delivery of queued) {
    if (!matchesWords(row.text_fallback, wordsOf({ words_json: delivery.words_json }))) {
      db.query("UPDATE message_webhook_deliveries SET status = 'failed', error_code = 'superseded', payload = '{}' WHERE id = ?").run(delivery.id);
      continue;
    }
    let at = now();
    try { at = (JSON.parse(delivery.payload) as { timestamp?: string }).timestamp ?? at; } catch { /* the CHECK keeps it valid */ }
    db.query("UPDATE message_webhook_deliveries SET payload = ? WHERE id = ?").run(JSON.stringify(messagePayload(delivery.event_type, row, channel, at)), delivery.id);
  }
}

/** Queues deliveries for one write's events (inside its transaction). */
export function enqueueOutgoing(events: readonly EventInput[]) {
  const relevant = events.filter((event): event is EventInput & { type: OutgoingEvent; messageId: string } =>
    (event.type === "message.created" || event.type === "message.updated" || event.type === "message.deleted") && typeof event.messageId === "string");
  if (!relevant.length) return;
  // Whatever the switch: what is already queued follows the message (a delete wipes, an edit refreshes).
  for (const event of relevant) {
    if (event.type === "message.deleted") { wipeDeleted.run(event.messageId); continue; }
    if (event.type !== "message.updated") continue;
    const row = messageRow(event.messageId);
    if (!row) continue;
    if (row.deleted_at !== null) { wipeDeleted.run(row.id); continue; }
    const channel = db.query("SELECT * FROM channels WHERE id = ?").get(row.channel_id) as ChannelRow | null;
    if (channel) refreshQueued(row, channel);
  }
  if (!webhookSwitch("outgoing")) return;
  const seen = new Set<string>();
  const hooksByChannel = new Map<string, WebhookRow[]>();
  let queued = 0;
  for (const event of relevant) {
    const key = `${event.type} ${event.messageId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    let hooks = hooksByChannel.get(event.channelId);
    if (!hooks) {
      hooks = db.query(`SELECT w.* FROM message_webhooks w JOIN channels wc ON wc.id = w.channel_id WHERE w.channel_id = ? AND w.direction = 'outgoing' AND ${ACTIVE_WEBHOOK_SQL}`).all(event.channelId) as WebhookRow[];
      hooksByChannel.set(event.channelId, hooks);
    }
    if (!hooks.length) continue;
    const channel = db.query("SELECT * FROM channels WHERE id = ?").get(event.channelId) as ChannelRow | null;
    if (!channel) continue;
    const row = messageRow(event.messageId);
    // System rows and webhook-authored messages never leave (T795).
    if (row && (row.author_kind === "system" || row.webhook_id)) continue;
    // MSG-E (D1586): an agent's answer leaves once, when it is there: its "Thinking…" row (created) never
    // does, nor a failed or cancelled one; the update that writes the answer goes out as `message.created`.
    let type: OutgoingEvent = event.type;
    if (row && isAgentReply(row) && event.type !== "message.deleted") {
      if (event.type === "message.created" || row.agent_state !== "done") continue;
      type = "message.created";
    }
    if (event.type !== "message.deleted" && (!row || row.deleted_at !== null)) continue;
    const at = now();
    for (const hook of hooks) {
      if (!eventsOf(hook).includes(type)) continue;
      // An answer is sent once (a second update never repeats it).
      if (type !== event.type && sentAnswer.get(hook.id, event.messageId)) continue;
      if (event.type === "message.deleted") {
        if (!sentBefore.get(hook.id, event.messageId)) continue;
      } else if (!matchesWords(row!.text_fallback, wordsOf(hook))) {
        continue;
      }
      const payload = event.type === "message.deleted"
        ? { type: event.type, timestamp: at, data: { channel: { id: channel.id, name: channel.name ?? "", kind: channel.kind }, message: { id: event.messageId, threadRootId: row?.thread_root_id ?? null } } }
        : messagePayload(type, row!, channel, at);
      insert.run(Bun.randomUUIDv7(), hook.id, type, event.messageId, JSON.stringify(payload), at, at, urlHash(hook.url ?? ""));
      queued += 1;
    }
  }
  if (queued) queueMicrotask(kickDispatch);
}

setEventHook(enqueueOutgoing);
