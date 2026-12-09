import { createHmac } from "node:crypto";
import { changedRows, db } from "../db";
import { egressFetch, EgressError } from "../agents/egress";
import { logger } from "../log";
import { notify } from "../notify";
import { messagesPath } from "../../shared/messages";
import { DELIVERY_RETENTION_DAYS, OUTGOING_BREAKER_FAILURES, OUTGOING_FAILURES_TO_PAUSE, OUTGOING_PER_MINUTE, OUTGOING_RETRY_MS } from "../../shared/messageWebhooks";
import { addressIsThisNook, openWebhookSecret, outgoingChanged, setDispatchKick, webhookAllowlist, type WebhookRow } from "./webhooks";
import { ACTIVE_WEBHOOK_SQL, webhookSwitch } from "./webhookState";

/**
 * The outgoing webhook dispatcher (docs/plan/MESSAGES.md §9.4, D1575, T792–T796), modelled on the mail
 * dispatcher: an unref'd tick, single-flight; each due delivery is claimed (`sending`), and a claim
 * left by a crash goes back to `queued` after two minutes. A pool of 6 sends per instance (a finished
 * send frees its slot at once), one per webhook, at most 2 per channel and 2 per creator; a webhook
 * slower than 2 s waits 10 s before its next send and goes after the fast ones (review MSG-D M5). Only
 * webhooks that can send now are looked at: rows of a paused webhook wait without taking a turn
 * (review MSG-D H1).
 *
 * Order (D1577): first attempts go in order, one in flight per webhook; a delivery that failed and
 * waits for its retry time steps aside, so later ones are sent meanwhile (order is best-effort:
 * receivers use `webhook-timestamp` and the message ids, not arrival order). After
 * OUTGOING_BREAKER_FAILURES (3) failed attempts in a row across the webhook, its new deliveries wait
 * behind the oldest failing one's next retry (a short circuit-breaker); a success closes it. Editing
 * the URL, Resume and Retry now make the waiting deliveries due at once.
 *
 * A send is a POST through the egress guard (`egressFetch`: https, every address checked and the
 * connection pinned to it, no redirects, never this Nook (also checked here against the origins'
 * ports, review MSG-D L6); private hosts only from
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
/** Sends in flight per instance (a pool: a finished send frees its slot at once). */
export const DISPATCH_CONCURRENCY = 6;
/** Heads looked at per fill (only webhooks that can send now). */
export const DISPATCH_SCAN = 200;
/**
 * Fairness (review MSG-D M5): at most this many sends in flight per channel and per creator, so one
 * creator's or channel's slow webhooks never take every slot; a webhook whose send took longer than
 * `slowMs` waits `slowCooldownMs` before its next one and goes after the fast ones. Tests shorten them.
 */
export const DISPATCH_FAIRNESS = { perChannel: 2, perCreator: 2, slowMs: 2_000, slowCooldownMs: 10_000, scan: DISPATCH_SCAN };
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
  const changed = changedRows(db.query("UPDATE message_webhooks SET paused_at = ?, pause_reason = ?, updated_at = ? WHERE id = ? AND paused_at IS NULL"), iso(nowMs), reason, iso(nowMs), webhook.id);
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
    // Opens the channel's details at Integrations with this webhook highlighted (review MSG-D B4).
    href: `${messagesPath(channel.name, channel.short_id)}/integrations/${webhook.id}`, dedupeKey: `messages:w:${webhook.id}`, push: true
  });
}

/** One failed attempt: the streak grows, and at 20 the webhook pauses. */
function failed(webhook: WebhookRow, nowMs: number) {
  const row = db.query("UPDATE message_webhooks SET failure_streak = failure_streak + 1 WHERE id = ? RETURNING failure_streak").get(webhook.id) as { failure_streak: number } | null;
  if (row && row.failure_streak >= OUTGOING_FAILURES_TO_PAUSE) pause(webhook, "failures", nowMs);
}

const RETRYABLE_EGRESS = new Set(["TIMEOUT", "NETWORK", "DNS_FAILED"]);

/** A message deleted since its delivery was queued: its content never leaves (review MSG-D M4, T796); true when dropped. */
function droppedAsDeleted(delivery: DeliveryRow) {
  if ((delivery.event_type !== "message.created" && delivery.event_type !== "message.updated") || !delivery.message_id) return false;
  const message = db.query("SELECT deleted_at FROM messages WHERE id = ?").get(delivery.message_id) as { deleted_at: string | null } | null;
  if (message && message.deleted_at === null) return false;
  db.query("UPDATE message_webhook_deliveries SET status = 'failed', claimed_at = NULL, error_code = 'message_deleted', payload = '{}' WHERE id = ?").run(delivery.id);
  return true;
}

/** Tests only: runs between the send-time checks and the request (a delete racing an in-flight send). */
let beforeRequestHook: (() => void | Promise<void>) | null = null;
export const setBeforeWebhookRequestForTests = (hook: (() => void | Promise<void>) | null) => { beforeRequestHook = hook; };

async function send(delivery: DeliveryRow, webhook: WebhookRow, nowMs: number): Promise<keyof DispatchCounts> {
  if (droppedAsDeleted(delivery)) return "failed";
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
    await beforeRequestHook?.();
    // A delete (or an edit) that landed while the host was being resolved: checked again right before the request (review MSG-D B12).
    if (droppedAsDeleted(delivery)) return "failed";
    const fresh = db.query("SELECT payload FROM message_webhook_deliveries WHERE id = ? AND status = 'sending'").get(delivery.id) as { payload: string } | null;
    const wiped = fresh?.payload === "{}" && (delivery.event_type === "message.created" || delivery.event_type === "message.updated");
    if (!fresh || wiped) {
      db.query("UPDATE message_webhook_deliveries SET status = 'failed', claimed_at = NULL, error_code = COALESCE(error_code, 'message_deleted') WHERE id = ? AND status = 'sending'").run(delivery.id);
      return "failed";
    }
    const payload = fresh.payload;
    const response = await egressFetch(webhook.url!, {
      method: "POST",
      headers: { "Content-Type": "application/json", "webhook-id": delivery.id, "webhook-timestamp": String(timestamp), "webhook-signature": signWebhook(secret, delivery.id, timestamp, payload) },
      body: payload
    // Never this Nook, whatever the allowlist says (review MSG-D L6): checked by the egress guard on the
    // very addresses it connects to (D1588), so a host re-resolved between two checks cannot slip past.
    }, SEND_CAPS, { allowlist: webhookAllowlist(), refuse: addressIsThisNook });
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
  return changedRows(db.query("UPDATE message_webhook_deliveries SET status = 'queued', claimed_at = NULL WHERE status = 'sending' AND (claimed_at IS NULL OR claimed_at < ?)"), iso(nowMs - CLAIM_TIMEOUT_MS));
}

let ticking = false;
let again = false;

/** Sends in flight now: in all, per channel and per creator (fairness, review MSG-D M5); one per webhook comes from the `sending` status. */
const inFlight = { total: 0, channels: new Map<string, number>(), creators: new Map<string, number>() };
const bump = (map: Map<string, number>, key: string, by: number) => {
  const next = (map.get(key) ?? 0) + by;
  if (next <= 0) map.delete(key);
  else map.set(key, next);
};
/** A webhook whose last send was slow: not before this time (the run's clock), and after the fast ones. */
const slowUntil = new Map<string, number>();

type HeadRow = DeliveryRow & { channel_id: string; created_by: string | null };

/**
 * Each sendable webhook's next delivery, when nothing of that webhook is being sent (D1577): its
 * oldest DUE queued delivery (one waiting for its retry time steps aside), or, while its breaker is
 * open (OUTGOING_BREAKER_FAILURES failed attempts in a row), its oldest queued delivery whatever its
 * time, so new ones wait behind the failing one's next retry. Only webhooks that can send now
 * (ACTIVE_WEBHOOK_SQL: not paused or revoked, creator live, channel live and unarchived) are looked
 * at, so rows held while a webhook is paused cost nothing (review MSG-D H1); they stay queued and go
 * when it resumes (within the 7 days). Webhooks cooling down after a slow send, and channels and
 * creators already at their fairness cap, are left out in SQL, so the LIMIT never fills with heads
 * that cannot go now and hides everyone else's (review MSG-D B1).
 */
const headsQuery = db.query(`SELECT d.*, w.channel_id, w.created_by FROM message_webhook_deliveries d
  JOIN message_webhooks w ON w.id = d.webhook_id JOIN channels wc ON wc.id = w.channel_id
  WHERE d.status = 'queued' AND d.next_at <= $now AND w.direction = 'outgoing' AND w.url IS NOT NULL AND ${ACTIVE_WEBHOOK_SQL}
    AND d.id = (SELECT h.id FROM message_webhook_deliveries h WHERE h.webhook_id = d.webhook_id AND h.status = 'queued'
      AND (w.failure_streak >= $breaker OR h.next_at <= $now) ORDER BY h.created_at, h.id LIMIT 1)
    AND NOT EXISTS (SELECT 1 FROM message_webhook_deliveries s WHERE s.webhook_id = d.webhook_id AND s.status = 'sending')
    AND d.webhook_id NOT IN (SELECT value FROM json_each($skipHooks))
    AND w.channel_id NOT IN (SELECT value FROM json_each($skipChannels))
    AND COALESCE(w.created_by, '') NOT IN (SELECT value FROM json_each($skipCreators))
  ORDER BY d.next_at, d.created_at LIMIT $limit`);

/** What the heads query leaves out now: cooling-down webhooks, and channels and creators at their cap. */
function skipLists(nowMs: number) {
  const full = (map: Map<string, number>, cap: number) => JSON.stringify([...map].filter(([, count]) => count >= cap).map(([key]) => key));
  return {
    skipHooks: JSON.stringify([...slowUntil].filter(([, until]) => until > nowMs).map(([id]) => id)),
    skipChannels: full(inFlight.channels, DISPATCH_FAIRNESS.perChannel),
    skipCreators: full(inFlight.creators, DISPATCH_FAIRNESS.perCreator)
  };
}

/**
 * One run at `nowMs` (tests pass their own clock): a pool of DISPATCH_CONCURRENCY sends. A finished
 * send frees its slot for the next head at once (no lockstep batches); one send per webhook (in
 * order), DISPATCH_FAIRNESS.perChannel per channel and .perCreator per creator are in flight at most,
 * so a few slow receivers cannot take every slot; a webhook whose last send was slow waits a
 * cool-down and goes after the fast ones. The run ends when nothing is in flight and nothing more is
 * due. Single-flight: null when one is already running (which then runs once more when it ends).
 */
export async function runWebhookDispatch(options: { nowMs?: number } = {}): Promise<DispatchCounts | null> {
  if (ticking) { again = true; return null; }
  ticking = true;
  const counts: DispatchCounts = { sent: 0, failed: 0, retried: 0, dead: 0, held: 0 };
  const clock = () => options.nowMs ?? Date.now();
  try {
    releaseStaleWebhookClaims(clock());
    await new Promise<void>((resolve) => {
      const done = () => { if (inFlight.total === 0) resolve(); };
      const fill = () => {
        try {
          // The switch off (D1576): nothing more is sent; queued rows wait and expire with the log.
          if (!webhookSwitch("outgoing")) return done();
          const nowMs = clock();
          // A full page after which something started (or was held) is asked again: the started
          // webhooks and the channels and creators that reached their cap are then left out in SQL.
          for (let pass = 0; pass < 50 && inFlight.total < DISPATCH_CONCURRENCY; pass += 1) {
          const heads = headsQuery.all({ now: iso(nowMs), limit: DISPATCH_FAIRNESS.scan, breaker: OUTGOING_BREAKER_FAILURES, ...skipLists(nowMs) }) as HeadRow[];
          const ordered = [...heads.filter((head) => !slowUntil.has(head.webhook_id)), ...heads.filter((head) => slowUntil.has(head.webhook_id))];
          let moved = false;
          for (const head of ordered) {
            if (inFlight.total >= DISPATCH_CONCURRENCY) break;
            const creator = head.created_by ?? "";
            if ((inFlight.channels.get(head.channel_id) ?? 0) >= DISPATCH_FAIRNESS.perChannel || (inFlight.creators.get(creator) ?? 0) >= DISPATCH_FAIRNESS.perCreator) continue;
            if ((slowUntil.get(head.webhook_id) ?? 0) > nowMs) continue;
            const webhook = db.query("SELECT * FROM message_webhooks WHERE id = ?").get(head.webhook_id) as WebhookRow | null;
            if (!webhook?.url) continue;
            const wait = capWait(webhook.id, nowMs);
            if (wait > 0) { hold(head.id, nowMs + wait); counts.held += 1; moved = true; continue; }
            if (changedRows(db.query("UPDATE message_webhook_deliveries SET status = 'sending', claimed_at = ? WHERE id = ? AND status = 'queued'"), iso(nowMs), head.id) !== 1) continue;
            sendTimes.get(webhook.id)!.push(nowMs);
            moved = true;
            inFlight.total += 1;
            bump(inFlight.channels, head.channel_id, 1);
            bump(inFlight.creators, creator, 1);
            const started = performance.now();
            void (async () => {
              try {
                counts[await send(head, webhook, nowMs)] += 1;
              } catch (error) {
                log.error("Webhook delivery failed", { delivery: head.id, err: error instanceof Error ? error.name : "unknown" });
                hold(head.id, nowMs + OUTGOING_RETRY_MS[0]);
                counts.held += 1;
              }
              if (performance.now() - started > DISPATCH_FAIRNESS.slowMs) slowUntil.set(webhook.id, clock() + DISPATCH_FAIRNESS.slowCooldownMs);
              else slowUntil.delete(webhook.id);
            })().finally(() => {
              inFlight.total -= 1;
              bump(inFlight.channels, head.channel_id, -1);
              bump(inFlight.creators, creator, -1);
              fill();
            });
          }
          if (!moved || heads.length < DISPATCH_FAIRNESS.scan) break;
          }
          done();
        } catch (error) {
          log.error("Webhook dispatch failed", { err: error instanceof Error ? error.name : "unknown" });
          done();
        }
      };
      fill();
    });
  } finally {
    ticking = false;
  }
  if (counts.sent || counts.failed || counts.dead || counts.retried) log.info("Webhook deliveries", { ...counts });
  if (again) {
    again = false;
    if (options.nowMs === undefined && process.env.NODE_ENV !== "test") setTimeout(() => { runWebhookDispatch().catch(() => log.error("Webhook dispatch failed")); }, 0);
  }
  return counts;
}

/** Deliveries older than the 7-day log go (any state). */
export function sweepWebhookDeliveries(nowMs = Date.now()) {
  return changedRows(db.query("DELETE FROM message_webhook_deliveries WHERE created_at < ?"), iso(nowMs - DELIVERY_RETENTION_DAYS * 86_400_000));
}

/** Tests only. */
export const resetWebhookDispatchForTests = () => { sendTimes.clear(); slowUntil.clear(); ticking = false; again = false; };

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
