import { config } from "../config";
import { db, now } from "../db";
import { messagePath, threadPath } from "../../shared/messages";
import type { OutgoingEvent, OutgoingPayload } from "../../shared/messageWebhooks";
import type { ChannelRow } from "./access";
import { setEventHook, type EventInput } from "./events";
import { filesOf } from "./files";
import { keyNames, messageRow, type MessageRow } from "./service";
import { eventsOf, kickDispatch, wordsOf, type WebhookRow } from "./webhooks";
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
 * - A delete is sent (ids only) to a webhook that was sent that message before (a queued or sent
 *   delivery in the 7-day log), so word filters and the loop guard hold for deletes too.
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
        author: author ? { id: author.id, name: author.display_name, kind: author.kind === "service" ? "integration" : "person" } : null,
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

const insert = db.query("INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, message_id, payload, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
const sentBefore = db.query("SELECT 1 FROM message_webhook_deliveries WHERE webhook_id = ? AND message_id = ? AND event_type <> 'message.deleted' AND status IN ('queued','sending','sent') LIMIT 1");

/** Queues deliveries for one write's events (inside its transaction). */
export function enqueueOutgoing(events: readonly EventInput[]) {
  const relevant = events.filter((event): event is EventInput & { type: OutgoingEvent; messageId: string } =>
    (event.type === "message.created" || event.type === "message.updated" || event.type === "message.deleted") && typeof event.messageId === "string");
  if (!relevant.length || !webhookSwitch("outgoing")) return;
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
    if (event.type !== "message.deleted" && (!row || row.deleted_at !== null)) continue;
    const at = now();
    for (const hook of hooks) {
      if (!eventsOf(hook).includes(event.type)) continue;
      if (event.type === "message.deleted") {
        if (!sentBefore.get(hook.id, event.messageId)) continue;
      } else if (!matchesWords(row!.text_fallback, wordsOf(hook))) {
        continue;
      }
      const payload = event.type === "message.deleted"
        ? { type: event.type, timestamp: at, data: { channel: { id: channel.id, name: channel.name ?? "", kind: channel.kind }, message: { id: event.messageId, threadRootId: row?.thread_root_id ?? null } } }
        : messagePayload(event.type, row!, channel, at);
      insert.run(Bun.randomUUIDv7(), hook.id, event.type, event.messageId, JSON.stringify(payload), at, at);
      queued += 1;
    }
  }
  if (queued) queueMicrotask(kickDispatch);
}

setEventHook(enqueueOutgoing);
