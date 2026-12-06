import { createHmac } from "node:crypto";
import { db } from "../db";
import { egressFetch, EgressError } from "../agents/egress";
import { logger } from "../log";
import { notify } from "../notify";
import { messagesPath } from "../../shared/messages";
import { DELIVERY_RETENTION_DAYS, OUTGOING_FAILURES_TO_PAUSE, OUTGOING_PER_MINUTE, OUTGOING_RETRY_MS } from "../../shared/messageWebhooks";
import { openWebhookSecret, outgoingChanged, setDispatchKick, webhookAllowlist, type WebhookRow } from "./webhooks";
import { ACTIVE_WEBHOOK_SQL, webhookSwitch } from "./webhookState";

/**
 * The outgoing webhook dispatcher (docs/plan/MESSAGES.md §9.4, D1575, T792–T796), modelled on the mail
 * dispatcher: an unref'd tick, single-flight; each due delivery is claimed (`sending`), and a claim
 * left by a crash goes back to `queued` after two minutes. At most 4 sends at once per instance and
 * one per webhook, in order (a webhook's next delivery waits for the one before it).
 *
 * A send is a POST through the egress guard (`egressFetch`: https, every address checked and the
 * connection pinned to it, no redirects, never this Nook; private hosts only from
 * MESSAGES_WEBHOOK_ALLOWED_HOSTS) with the Standard Webhooks headers, 5 s in all; the answer is read
 * (64 KiB at most) and thrown away. 2xx: sent. Network errors, time-outs, 408, 429 (its Retry-After,
 * up to 6 h) and 5xx retry after 30 s, 2 min, 10 min, 1 h and 6 h, then `dead`; any other 4xx (and a
 * redirect, or an address the guard refuses) fails at once; 410 pauses the webhook (`gone`). 20 failed
 * attempts in a row pause it (`failures`) and tell its creator in the bell. 60 sends a minute per
 * webhook (more wait). Nothing is sent while the admin switch is off: queued rows wait and expire with
 * the 7-day log. URLs, headers, bodies and secrets are never logged: only ids, statuses and codes.
 */

const log = logger("messages");
export const DISPATCH_TICK_MS = 5_000;
export const DISPATCH_CONCURRENCY = 4;
export const DISPATCH_BATCH = 20;
export const CLAIM_TIMEOUT_MS = 2 * 60_000;
export const SEND_CAPS = { maxBytes: 65_536, firstByteMs: 5_000, idleMs: 5_000, totalMs: 5_000 };
const MAX_RETRY_AFTER_MS = 6 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** `v1,<base64 HMAC-SHA256>` of `id.timestamp.body` with the secret's bytes (Standard Webhooks; `whsec_` + base64). */
export function signWebhook(secret: string, id: string, timestamp: number, body: string) {
  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

type DeliveryRow = { id: string; webhook_id: string; event_type: string; message_id: string | null; payload: string; status: string; attempts: number; next_at: string; created_at: string };
export type DispatchCounts = { sent: number; failed: number; retried: number; dead: number; held: number };

/** Sends a webhook made in the last minute, for the per-webhook cap (in memory; a restart forgets, the cap is a courtesy to the receiver). */
const sendTimes = new Map<string, number[]>();
function capWait(webhookId: string, nowMs: number) {
  const recent = (sendTimes.get(webhookId) ?? []).filter((stamp) => stamp > nowMs - 60_000);
  sendTimes.set(webhookId, recent);
  return recent.length >= OUTGOING_PER_MINUTE ? recent[0]! + 60_000 - nowMs : 0;
}

/** Retry-After as milliseconds (seconds or an HTTP date), capped at 6 h; null when absent or unreadable. */
function retryAfterMs(value: string | null, nowMs: number) {
  if (!value) return null;
  const seconds = /^\d{1,9}$/.test(value.trim()) ? Number(value.trim()) * 1000 : Date.parse(value) - nowMs;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, MAX_RETRY_AFTER_MS) : null;
}

function finish(id: string, status: "sent" | "failed" | "dead", nowMs: number, outcome: { lastStatus?: number | null; errorCode?: string | null }) {
  db.query(`UPDATE message_webhook_deliveries SET status = ?, attempts = attempts + 1, claimed_at = NULL, last_status = ?, error_code = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END WHERE id = ?`)
    .run(status, outcome.lastStatus ?? null, outcome.errorCode ?? null, status, iso(nowMs), id);
}

function retry(id: string, nextMs: number, outcome: { lastStatus?: number | null; errorCode?: string | null }) {
  db.query("UPDATE message_webhook_deliveries SET status = 'queued', attempts = attempts + 1, claimed_at = NULL, next_at = ?, last_status = ?, error_code = ? WHERE id = ?")
    .run(iso(nextMs), outcome.lastStatus ?? null, outcome.errorCode ?? null, id);
}

const hold = (id: string, nextMs: number) => db.query("UPDATE message_webhook_deliveries SET status = 'queued', claimed_at = NULL, next_at = ? WHERE id = ?").run(iso(nextMs), id);

function pause(webhook: WebhookRow, reason: "gone" | "failures", nowMs: number) {
  const changed = db.query("UPDATE message_webhooks SET paused_at = ?, pause_reason = ?, updated_at = ? WHERE id = ? AND paused_at IS NULL").run(iso(nowMs), reason, iso(nowMs), webhook.id).changes;
  if (!changed) return;
  // The banner loses this host (D1575).
  outgoingChanged(webhook.channel_id, null);
  if (!webhook.created_by) return;
  const channel = db.query("SELECT name, short_id FROM channels WHERE id = ?").get(webhook.channel_id) as { name: string | null; short_id: string } | null;
  if (!channel) return;
  // The creator hears it in the bell (no message content; the channel and the webhook's names only).
  notify({
    userIds: [webhook.created_by], module: "messages", topic: "messages.webhook", includeActor: true,
    title: reason === "gone" ? `The outgoing webhook "${webhook.name}" in #${channel.name ?? ""} was turned off: its receiver answered 410 Gone` : `The outgoing webhook "${webhook.name}" in #${channel.name ?? ""} was paused after ${OUTGOING_FAILURES_TO_PAUSE} failed deliveries`,
    href: messagesPath(channel.name, channel.short_id), dedupeKey: `messages:w:${webhook.id}`, push: true
  });
}

/** One failed attempt: the streak grows, and at 20 the webhook pauses. */
function failed(webhook: WebhookRow, nowMs: number) {
  const row = db.query("UPDATE message_webhooks SET failure_streak = failure_streak + 1 WHERE id = ? RETURNING failure_streak").get(webhook.id) as { failure_streak: number } | null;
  if (row && row.failure_streak >= OUTGOING_FAILURES_TO_PAUSE) pause(webhook, "failures", nowMs);
}

const RETRYABLE_EGRESS = new Set(["TIMEOUT", "NETWORK", "DNS_FAILED"]);

async function send(delivery: DeliveryRow, webhook: WebhookRow, nowMs: number): Promise<keyof DispatchCounts> {
  let secret: string;
  try {
    secret = openWebhookSecret(webhook.id, webhook.secret_ct ?? "");
  } catch {
    finish(delivery.id, "failed", nowMs, { errorCode: "secret_unreadable" });
    return "failed";
  }
  const timestamp = Math.floor(nowMs / 1000);
  let status: number | null = null;
  let code: string | null = null;
  let retryAfter: number | null = null;
  try {
    const response = await egressFetch(webhook.url!, {
      method: "POST",
      headers: { "Content-Type": "application/json", "webhook-id": delivery.id, "webhook-timestamp": String(timestamp), "webhook-signature": signWebhook(secret, delivery.id, timestamp, delivery.payload) },
      body: delivery.payload
    }, SEND_CAPS, { allowlist: webhookAllowlist() });
    status = response.status;
    retryAfter = retryAfterMs(response.headers.get("Retry-After"), nowMs);
    // The answer is read (bounded) and thrown away.
    try { for await (const _chunk of response.body) { /* discarded */ } } catch { /* too large or cut: the status stands */ }
    response.cancel();
  } catch (error) {
    code = error instanceof EgressError ? error.code : "NETWORK";
  }
  if (status !== null && status >= 200 && status < 300) {
    finish(delivery.id, "sent", nowMs, { lastStatus: status });
    db.query("UPDATE message_webhooks SET failure_streak = 0, last_used_at = ? WHERE id = ?").run(iso(nowMs), webhook.id);
    return "sent";
  }
  const outcome = { lastStatus: status !== null && status >= 100 && status <= 599 ? status : null, errorCode: code ?? (status !== null ? `http_${status}` : "NETWORK") };
  failed(webhook, nowMs);
  if (status === 410) {
    finish(delivery.id, "dead", nowMs, outcome);
    pause(webhook, "gone", nowMs);
    return "dead";
  }
  const retryable = status === null ? RETRYABLE_EGRESS.has(code ?? "") : status === 408 || status === 429 || status >= 500;
  if (!retryable) {
    finish(delivery.id, "failed", nowMs, outcome);
    return "failed";
  }
  const attempt = delivery.attempts + 1;
  if (attempt > OUTGOING_RETRY_MS.length) {
    finish(delivery.id, "dead", nowMs, outcome);
    return "dead";
  }
  const delay = (status === 429 || status === 503) && retryAfter !== null ? Math.max(retryAfter, 1000) : OUTGOING_RETRY_MS[attempt - 1]!;
  retry(delivery.id, nowMs + delay, outcome);
  return "retried";
}

/** Claims left by a crash go back to the queue (the delivery id, its `webhook-id`, stays the same). */
export function releaseStaleWebhookClaims(nowMs = Date.now()) {
  return db.query("UPDATE message_webhook_deliveries SET status = 'queued', claimed_at = NULL WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < ?)").run(iso(nowMs - CLAIM_TIMEOUT_MS)).changes;
}

let ticking = false;

/** One tick at `nowMs` (tests pass their own clock). Single-flight: null when one is already running. */
export async function runWebhookDispatch(options: { nowMs?: number } = {}): Promise<DispatchCounts | null> {
  if (ticking) return null;
  ticking = true;
  const counts: DispatchCounts = { sent: 0, failed: 0, retried: 0, dead: 0, held: 0 };
  try {
    const nowMs = options.nowMs ?? Date.now();
    releaseStaleWebhookClaims(nowMs);
    // The switch off (D1576): nothing is sent; queued rows wait and expire with the log.
    if (!webhookSwitch("outgoing")) return counts;
    // Each webhook's oldest queued delivery, when due and nothing of that webhook is being sent.
    const heads = db.query(`SELECT d.* FROM message_webhook_deliveries d
      WHERE d.status = 'queued' AND d.next_at <= $now
        AND d.id = (SELECT h.id FROM message_webhook_deliveries h WHERE h.webhook_id = d.webhook_id AND h.status = 'queued' ORDER BY h.created_at, h.id LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM message_webhook_deliveries s WHERE s.webhook_id = d.webhook_id AND s.status = 'sending')
      ORDER BY d.next_at, d.created_at LIMIT $limit`).all({ now: iso(nowMs), limit: DISPATCH_BATCH }) as DeliveryRow[];
    const jobs: Array<() => Promise<void>> = [];
    for (const delivery of heads) {
      const webhook = db.query(`SELECT w.* FROM message_webhooks w JOIN channels wc ON wc.id = w.channel_id WHERE w.id = ? AND ${ACTIVE_WEBHOOK_SQL}`).get(delivery.webhook_id) as WebhookRow | null;
      // Paused, creator blocked, channel archived or binned: held (an unpause or unarchive sends it, within the log's 7 days).
      if (!webhook || !webhook.url) { counts.held += 1; continue; }
      const wait = capWait(webhook.id, nowMs);
      if (wait > 0) { hold(delivery.id, nowMs + wait); counts.held += 1; continue; }
      if (db.query("UPDATE message_webhook_deliveries SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'queued'").run(iso(nowMs), delivery.id).changes !== 1) continue;
      sendTimes.get(webhook.id)!.push(nowMs);
      jobs.push(async () => {
        try {
          counts[await send(delivery, webhook, nowMs)] += 1;
        } catch (error) {
          log.error("Webhook delivery failed", { delivery: delivery.id, err: error instanceof Error ? error.name : "unknown" });
          hold(delivery.id, nowMs + OUTGOING_RETRY_MS[0]);
          counts.held += 1;
        }
      });
    }
    for (let start = 0; start < jobs.length; start += DISPATCH_CONCURRENCY) await Promise.all(jobs.slice(start, start + DISPATCH_CONCURRENCY).map((job) => job()));
  } finally {
    ticking = false;
  }
  if (counts.sent || counts.failed || counts.dead || counts.retried) log.info("Webhook deliveries", { ...counts });
  return counts;
}

/** Deliveries older than the 7-day log go (any state). */
export function sweepWebhookDeliveries(nowMs = Date.now()) {
  return db.query("DELETE FROM message_webhook_deliveries WHERE created_at < ?").run(iso(nowMs - DELIVERY_RETENTION_DAYS * 86_400_000)).changes;
}

/** Tests only. */
export const resetWebhookDispatchForTests = () => { sendTimes.clear(); ticking = false; };

let timer: ReturnType<typeof setInterval> | null = null;
let sweeper: ReturnType<typeof setInterval> | null = null;

/** Starts the 5 s dispatcher and the hourly sweep (unref'd). The test suite runs ticks itself. */
export function startWebhookDispatcher() {
  if (timer) return;
  releaseStaleWebhookClaims();
  if (process.env.NODE_ENV === "test") return;
  const tick = () => { runWebhookDispatch().catch(() => log.error("Webhook dispatch failed")); };
  setDispatchKick(() => { setTimeout(tick, 0); });
  timer = setInterval(tick, DISPATCH_TICK_MS);
  timer.unref();
  sweeper = setInterval(() => { try { sweepWebhookDeliveries(); } catch { log.error("Webhook delivery sweep failed"); } }, 3_600_000);
  (sweeper as { unref?: () => void }).unref?.();
}
