/**
 * Messages webhooks (docs/plan/MESSAGES.md §9.3–9.5, D1574–D1576): the shapes the server, the client,
 * and the tests share. Pure.
 */

export const WEBHOOK_DIRECTIONS = ["incoming", "outgoing"] as const;
export type WebhookDirection = typeof WEBHOOK_DIRECTIONS[number];

/** What an outgoing webhook may be sent (D1575). `ping` is only the Test button's event. */
export const OUTGOING_EVENTS = ["message.created", "message.updated", "message.deleted"] as const;
export type OutgoingEvent = typeof OUTGOING_EVENTS[number];
export type DeliveryEventType = OutgoingEvent | "ping";

export type WebhookPauseReason = "manual" | "gone" | "failures";
export const DELIVERY_STATUSES = ["queued", "sending", "sent", "failed", "dead"] as const;
export type DeliveryStatus = typeof DELIVERY_STATUSES[number];

/** Retries of a failed outgoing delivery (D1575): after 30 s, 2 min, 10 min, 1 h and 6 h, then `dead`. */
export const OUTGOING_RETRY_MS = [30_000, 120_000, 600_000, 3_600_000, 21_600_000] as const;
/** Failed attempts in a row that pause an outgoing webhook and tell its creator (D1575). */
export const OUTGOING_FAILURES_TO_PAUSE = 20;
/**
 * The short circuit-breaker (D1577): after this many failed attempts in a row across a webhook, its new
 * deliveries wait behind the oldest failing one's next retry (a dead endpoint is not hammered). Below it,
 * a delivery waiting for its retry time steps aside and later ones are sent meanwhile (order is best-effort).
 */
export const OUTGOING_BREAKER_FAILURES = 3;
/** Deliveries one outgoing webhook may send a minute (excess waits, never dropped). */
export const OUTGOING_PER_MINUTE = 60;
/** How long deliveries (and so Send again) are kept. */
export const DELIVERY_RETENTION_DAYS = 7;

/**
 * One webhook as a channel's managers see it (`GET /api/messages/channels/:ref/webhooks`). Never the
 * incoming token or the outgoing secret (each is shown once, when created or rotated).
 *
 * - `active`: it works now: not paused, its creator's account is live, the admin switch of its
 *   direction is on, and the channel is not archived.
 * - Incoming: `tokenPrefix` (the first characters of the token, to tell URLs apart), `allowChannelMention`.
 * - Outgoing: `url` and its `host`, `events`, `words` (empty: every message), `failureStreak`.
 */
export type WebhookView = {
  id: string;
  channelId: string;
  direction: WebhookDirection;
  name: string;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
  paused: boolean;
  pauseReason: WebhookPauseReason | null;
  active: boolean;
  tokenPrefix: string | null;
  allowChannelMention: boolean;
  url: string | null;
  host: string | null;
  events: OutgoingEvent[];
  words: string[];
  failureStreak: number;
};

/** `GET /api/messages/channels/:ref/webhooks`: managers get every webhook; other readers get `webhooks: []` and the banner hosts. */
export type ChannelWebhooksResponse = {
  webhooks: WebhookView[];
  canManage: boolean;
  /** The admin switches (D1576), so the screen can say why creating is off. */
  switches: { incoming: boolean; outgoing: boolean };
  outgoing: { hosts: string[] };
};

/** One row of the delivery log (managers): no payload, no content. */
export type DeliveryView = {
  id: string;
  type: DeliveryEventType;
  status: DeliveryStatus;
  attempts: number;
  lastStatus: number | null;
  errorCode: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAt: string | null;
  /** Whether Send again would work now (within the 7 days, payload kept, same URL, message unchanged). */
  canResend: boolean;
};

/** Why a delivery cannot be sent again (`DELIVERY_EXPIRED`'s `reason`). */
export type DeliveryExpiredReason = "too_old" | "message_deleted" | "message_edited" | "url_changed";
/** Why an outgoing URL is refused (`URL_REFUSED`'s `reason`). */
export type UrlRefusedReason = "not_https" | "private_address" | "this_instance" | "invalid" | "credentials";

/** `GET /api/messages/admin/webhooks` (admins, D1576, D73): counts, and names for public channels only. */
export type AdminWebhooksResponse = {
  switches: { incoming: boolean; outgoing: boolean };
  counts: { incoming: number; outgoing: number };
  public: Array<{ channelId: string; channelName: string; webhookName: string; direction: WebhookDirection; host: string | null; paused: boolean }>;
};

/**
 * The outgoing payload (D1575), signed with the Standard Webhooks headers. `message` for
 * `message.deleted` holds ids only. `truncated`: the text was cut to keep the body under 128 KiB.
 */
export type OutgoingPayload = {
  type: DeliveryEventType;
  timestamp: string;
  data: {
    channel: { id: string; name: string; kind: "public" | "private" };
    message?: {
      id: string;
      threadRootId: string | null;
      /** MSG-E (D1586): an agent's finished answer is `kind: "agent"` (its id, its name then) with `runBy`, the person who ran it. */
      author?: { id: string | null; name: string; kind: "person" | "integration" | "agent"; runBy?: { id: string; name: string } | null } | null;
      via?: string | null;
      text?: string;
      markdown?: string;
      blocks?: unknown[] | null;
      files?: Array<{ name: string; mime: string | null; size: number | null }>;
      createdAt?: string;
      editedAt?: string | null;
      url?: string;
      truncated?: boolean;
    };
    webhook?: { id: string; name: string };
  };
};
