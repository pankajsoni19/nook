import { createHash, createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "../auth";
import { config } from "../config";
import { audit, db, now } from "../db";
import { agentNet, checkSavedEndpoint, EgressError } from "../agents/egress";
import { openSecret, sealSecret } from "../agents/secrets";
import { isPrivateAddress } from "../calendar/push";
import { clientIp } from "../clientAddress";
import { mailTwoFactor } from "../mail/triggers";
import { publicNotFound } from "../public/middleware";
import { publicLimit } from "../public/limits";
import { workspaceKey } from "../public/secret";
import { checkReauth, type ReauthInput } from "../reauth";
import { fullSetKey } from "../reactions/emojiSet";
import { canWriteContent } from "../team/userRole";
import { readBoundedBody } from "../validation";
import { onWorkspaceSettingsChanged } from "../workspaceSettings";
import { isDmKind, MESSAGE_LIMITS } from "../../shared/messages";
import {
  DELIVERY_RETENTION_DAYS, OUTGOING_EVENTS,
  type AdminWebhooksResponse, type ChannelWebhooksResponse, type DeliveryExpiredReason, type DeliveryView, type OutgoingEvent, type UrlRefusedReason, type WebhookDirection, type WebhookPauseReason, type WebhookView
} from "../../shared/messageWebhooks";
import { logger } from "../log";
import { account, channelLevel, channelRow, levelAtLeast, type ChannelRow } from "./access";
import { notifyMessage } from "./notifications";
import { indexMessage } from "./search";
import { fallbackText, hasLink, invalid, MessagesError, nextSeq, notFound, write } from "./service";
import { jsonTooDeep, mapSlackPayload } from "./slackPayload";
import { ACTIVE_WEBHOOK_SQL, hostOf, outgoingHosts, webhookSwitch } from "./webhookState";

/**
 * Messages' webhooks (docs/plan/MESSAGES.md §9.3–9.5, D1574–D1576, T790–T797): their management by a
 * channel's managers, the public incoming URL, and the admin overview. Outgoing deliveries are queued
 * by outgoing.ts and sent by webhookDispatch.ts.
 *
 * - Managers and owners of a channel (public or private, never a DM) who can write content manage its
 *   webhooks; creating, rotating and revoking ask for recent re-authentication (as API keys do) and
 *   are audited with ids only. At most 10 live webhooks per channel and direction.
 * - Incoming: the token is 32 random bytes, shown once in the URL; only its SHA-256 and an 8-character
 *   prefix are stored, and the public route finds it by that hash (an indexed lookup on a hash: no
 *   timing on the token). Unknown, revoked, paused, switched off, a blocked creator, an archived or
 *   binned channel: the one public 404.
 * - Outgoing: the URL is checked when saved (https; http and private addresses only for hosts in
 *   MESSAGES_WEBHOOK_ALLOWED_HOSTS; never this Nook) and again on every send by the egress guard; the
 *   `whsec_` signing secret is shown once and sealed (AES-256-GCM) under a key derived from the
 *   workspace key.
 */

const log = logger("messages");

// ---------------------------------------------------------------- rows

export type WebhookRow = {
  id: string; channel_id: string; direction: WebhookDirection; name: string; created_by: string | null; token_hash: string | null; token_prefix: string | null;
  url: string | null; secret_ct: string | null; events_json: string; words_json: string; allow_channel_mention: number; failure_streak: number;
  paused_at: string | null; pause_reason: WebhookPauseReason | null; last_used_at: string | null; created_at: string; updated_at: string; revoked_at: string | null;
};

const parseList = (value: string): string[] => {
  try { const parsed = JSON.parse(value) as unknown; return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []; } catch { return []; }
};
export const eventsOf = (row: Pick<WebhookRow, "events_json">) => parseList(row.events_json).filter((item): item is OutgoingEvent => (OUTGOING_EVENTS as readonly string[]).includes(item));
export const wordsOf = (row: Pick<WebhookRow, "words_json">) => parseList(row.words_json);

/** Whether a webhook works now (D1576 switch included). */
export function webhookActive(row: WebhookRow): boolean {
  if (!webhookSwitch(row.direction)) return false;
  return db.query(`SELECT 1 FROM message_webhooks w JOIN channels wc ON wc.id = w.channel_id WHERE w.id = ? AND ${ACTIVE_WEBHOOK_SQL}`).get(row.id) !== null;
}

function views(rows: readonly WebhookRow[]): WebhookView[] {
  const creators = new Map((rows.length ? db.query("SELECT id, display_name FROM users WHERE id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify([...new Set(rows.flatMap((row) => row.created_by ? [row.created_by] : []))])) as Array<{ id: string; display_name: string }> : []).map((row) => [row.id, row.display_name]));
  return rows.map((row) => ({
    id: row.id, channelId: row.channel_id, direction: row.direction, name: row.name,
    createdBy: row.created_by && creators.has(row.created_by) ? { id: row.created_by, name: creators.get(row.created_by)! } : null,
    createdAt: row.created_at, updatedAt: row.updated_at, lastUsedAt: row.last_used_at,
    paused: row.paused_at !== null, pauseReason: row.pause_reason, active: webhookActive(row),
    tokenPrefix: row.direction === "incoming" ? row.token_prefix : null,
    allowChannelMention: row.allow_channel_mention === 1,
    url: row.url, host: row.url ? hostOf(row.url) || null : null,
    events: row.direction === "outgoing" ? eventsOf(row) : [], words: row.direction === "outgoing" ? wordsOf(row) : [],
    failureStreak: row.failure_streak
  }));
}

const webhookQuery = db.query("SELECT * FROM message_webhooks WHERE id = ? AND revoked_at IS NULL");
export const webhookRow = (id: string) => /^[0-9a-f-]{36}$/i.test(id) ? webhookQuery.get(id.toLowerCase()) as WebhookRow | null : null;

// ---------------------------------------------------------------- who manages

/** A channel (public or private) the person manages and may write content in; DMs refused (D1574). */
function requireManaged(ref: string, userId: string): ChannelRow {
  const channel = channelRow(ref);
  const level = channelLevel(channel, userId);
  if (!channel || level === "none") throw notFound();
  if (isDmKind(channel.kind)) throw new MessagesError(403, "WEBHOOKS_CHANNELS_ONLY", "Webhooks are for channels, not direct messages");
  if (!levelAtLeast(level, "manage")) throw new MessagesError(403, "NOT_MANAGER", "Only the channel's managers can do this");
  if (!canWriteContent(userId)) throw new MessagesError(403, "READ_ONLY", "Your team role is read-only");
  return channel;
}

/** A live webhook of a channel the person manages (404 otherwise, so ids tell nothing). */
function requireWebhook(id: string, userId: string): { webhook: WebhookRow; channel: ChannelRow } {
  const webhook = webhookRow(id);
  if (!webhook) throw notFound();
  try {
    return { webhook, channel: requireManaged(webhook.channel_id, userId) };
  } catch (error) {
    if (error instanceof MessagesError && error.status === 403 && levelAtLeast(channelLevel(channelRow(webhook.channel_id), userId), "manage")) throw error;
    throw notFound();
  }
}

const refuseArchivedChannel = (channel: ChannelRow) => {
  if (channel.archived_at !== null) throw new MessagesError(403, "CHANNEL_ARCHIVED", "This conversation is archived; unarchive it to make changes");
};

function requireSwitch(direction: WebhookDirection) {
  if (!webhookSwitch(direction)) {
    throw new MessagesError(403, "WEBHOOKS_OFF", direction === "incoming" ? "An admin has turned incoming webhooks off (Settings → Workspace)" : "An admin has turned outgoing webhooks off (Settings → Workspace)");
  }
}

/**
 * Failed re-authentication attempts at the webhook routes (review MSG-D B10), as the vault's: 10 per
 * 10 minutes per person, then 429 with Retry-After. Only attempts that carried a password or a code
 * count (the dialogs first try without proof, to learn whether the step is needed); every failed one
 * is audited (`messages.webhook_reauth_failed`, ids only). In memory: a restart forgets.
 */
export const WEBHOOK_REAUTH_LIMIT = { limit: 10, windowMs: 10 * 60_000 };
const reauthFailures = new Map<string, number[]>();
function reauthWait(userId: string, time = Date.now()) {
  const stamps = (reauthFailures.get(userId) ?? []).filter((stamp) => stamp > time - WEBHOOK_REAUTH_LIMIT.windowMs);
  reauthFailures.set(userId, stamps);
  return stamps.length >= WEBHOOK_REAUTH_LIMIT.limit ? Math.max(1, Math.ceil((stamps[0]! + WEBHOOK_REAUTH_LIMIT.windowMs - time) / 1000)) : 0;
}

async function requireReauth(userId: string, input: ReauthInput, purpose: string, sessionId: string | undefined) {
  const proof = Boolean(input.password || input.totpCode || input.recoveryCode);
  const wait = reauthWait(userId);
  if (wait) throw new MessagesError(429, "RATE_LIMITED", "Too many tries. Try again later.", { retryAfter: wait });
  const result = await checkReauth(userId, input, purpose, sessionId);
  if (!result.ok) {
    if (proof) {
      reauthFailures.get(userId)!.push(Date.now());
      audit(userId, null, "messages.webhook_reauth_failed", { purpose });
    }
    throw new MessagesError(401, result.code, result.error);
  }
  if (result.recoveryCodeUsed) mailTwoFactor(userId, "recovery_used");
}

// ---------------------------------------------------------------- secrets

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** The destination a delivery is made for (stored on it): Send again is refused once the webhook's URL changed. */
export const urlHash = (url: string) => createHash("sha256").update(`nook:webhook-url:${url}`).digest("hex").slice(0, 32);
const newToken = () => randomBytes(32).toString("base64url");
export const incomingUrl = (token: string) => `${config.appOrigin}/api/public/messages/hooks/${token}`;

/** The key outgoing secrets are sealed under: derived from the workspace key (DATA_DIR/workspace.key), labelled for this use. */
const sealingKey = () => createHmac("sha256", workspaceKey()).update("nook:messages-webhook-secret:v1").digest();
const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;
export const sealWebhookSecret = (webhookId: string, secret: string) => sealSecret("message_webhook", webhookId, secret, sealingKey());
export const openWebhookSecret = (webhookId: string, envelope: string) => openSecret("message_webhook", webhookId, envelope, sealingKey());

/** The private hosts outgoing webhooks may reach (MESSAGES_WEBHOOK_ALLOWED_HOSTS). */
export const webhookAllowlist = () => config.messages.webhookAllowedHosts;

/**
 * Why a URL is refused, in words a channel manager can act on (review MSG-D B3): a `reason` code and
 * text without configuration names (admins get a "How to allow it" link to OPERATIONS.md instead).
 */
export const URL_REFUSED_TEXT: Record<UrlRefusedReason, string> = {
  not_https: "Use an https:// address.",
  private_address: "This address is inside your network. An admin must allow it first.",
  this_instance: "This address points at this Nook.",
  invalid: "Enter a full address, starting with https://",
  credentials: "Leave the name and password out of the address."
};
const refused = (reason: UrlRefusedReason, text = URL_REFUSED_TEXT[reason]) => invalid(text, "URL_REFUSED", { reason });

/** The egress guard's refusal as a reason (its words name configuration; ours do not). */
function refusalReason(error: EgressError): UrlRefusedReason {
  if (error.code === "PRIVATE_ADDRESS") return "private_address";
  if (/credentials/i.test(error.message)) return "credentials";
  if (/this Nook/i.test(error.message)) return "this_instance";
  if (/https|Plain http/i.test(error.message)) return "not_https";
  return "invalid";
}

/** The save-time URL rules (T792): the egress guard's, with this feature's own allowlist; `localhost` names too. */
export function checkOutgoingUrl(value: string): URL {
  let url: URL;
  try {
    url = checkSavedEndpoint(value, { allowlist: webhookAllowlist(), allowlistName: "MESSAGES_WEBHOOK_ALLOWED_HOSTS" });
  } catch (error) {
    if (error instanceof EgressError) throw refused(refusalReason(error));
    throw error;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  const listed = webhookAllowlist().includes(host);
  if (!listed && (host === "localhost" || host.endsWith(".localhost"))) throw refused("private_address");
  if (isIP(host) && addressIsThisNook(host, portOf(url))) throw refused("this_instance");
  if (url.toString().length > 2048) throw refused("invalid", "The address is too long.");
  return url;
}

const portOf = (url: URL) => Number(url.port || (url.protocol === "https:" ? 443 : 80));
const isLoopback = (address: string) => {
  const value = address.replace(/%.*$/, "").toLowerCase();
  return /^127\./.test(value) || value === "0.0.0.0" || value === "::1" || value === "::" || /^::ffff:(127\.|7f[0-9a-f]{2}:)/.test(value);
};
/**
 * Whether an address and port reach this Nook (review MSG-D L6), whatever the allowlist says: a
 * private or local address on the port Nook listens on, or a loopback address on the port of one of
 * its origins (a reverse proxy on the same host). Other private addresses on 443 stay allowed when
 * listed (an internal receiver behind the same proxy port is a normal setup).
 */
export function addressIsThisNook(address: string, port: number) {
  if (port === config.port && isPrivateAddress(address)) return true;
  return isLoopback(address) && [...config.appOrigins].some((origin) => { try { return portOf(new URL(origin)) === port; } catch { return false; } });
}

/** Send time (and so Test and Send again): the URL's host as it resolves NOW (the resolver seam), refused when it is this Nook. */
export async function pointsAtThisNook(value: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (isIP(host)) addresses = [host];
  else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      addresses = await Promise.race([agentNet.resolve(host), new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), agentNet.resolveTimeoutMs); })]);
    } catch {
      // Unresolvable: the egress guard answers DNS_FAILED itself.
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  return addresses.some((address) => addressIsThisNook(address, portOf(url)));
}

/**
 * The channel's banner hosts may have changed (an outgoing webhook added, given a new address, paused,
 * resumed or removed): a `channel.updated` frame, so members' open views fetch the channel again (D1575).
 */
export const outgoingChanged = (channelId: string, actorId: string | null) => write((events) => { events.push({ channelId, type: "channel.updated", actorId }); });

const WEBHOOK_SWITCH_FIELDS = [["messagesIncomingWebhooks", "incoming"], ["messagesOutgoingWebhooks", "outgoing"]] as const;
/**
 * An admin turned a direction's switch off or on (D1576): every channel with a live webhook of that
 * direction gets a `channel.updated`, so members' open banners and managers' Integrations follow at once.
 */
export function webhookSwitchesChanged(changed: readonly string[], actorId: string | null) {
  const directions = WEBHOOK_SWITCH_FIELDS.filter(([field]) => changed.includes(field)).map(([, direction]) => direction);
  if (!directions.length) return;
  const rows = db.query(`SELECT DISTINCT w.channel_id FROM message_webhooks w JOIN channels c ON c.id = w.channel_id
    WHERE w.revoked_at IS NULL AND c.deleted_at IS NULL AND w.direction IN (SELECT value FROM json_each(?))`).all(JSON.stringify(directions)) as Array<{ channel_id: string }>;
  if (rows.length) write((events) => { for (const row of rows) events.push({ channelId: row.channel_id, type: "channel.updated", actorId }); });
}
// The shared settings module swallows a listener's error; ours is logged (review MSG-D B12).
onWorkspaceSettingsChanged((changed, actorId) => {
  try { webhookSwitchesChanged(changed, actorId); } catch (error) {
    log.error("Webhook switch change not sent to open views", { err: error instanceof Error ? error.name : "unknown" });
  }
});

const cleanWords = (words: readonly string[]) => {
  const list = [...new Set(words.map((word) => word.trim().toLowerCase()).filter(Boolean))];
  if (list.length > MESSAGE_LIMITS.outgoingWords || list.some((word) => word.length > MESSAGE_LIMITS.outgoingWordLength)) {
    throw invalid(`Up to ${MESSAGE_LIMITS.outgoingWords} words of at most ${MESSAGE_LIMITS.outgoingWordLength} characters`, "INVALID_WORDS");
  }
  return list;
};
/**
 * A webhook's own name, at create and rename (review MSG-D B11): invisible and bidi characters stripped,
 * NFKC, 1 to 80 characters, and refused (INVALID_NAME, with a reason and words) when it folds to a
 * person's or an integration's name on the team, a reserved name, this instance's name, or carries a
 * badge glyph, with the same fold as `vetUsername`. "bot" is allowed here: the BOT badge is shown anyway.
 */
export function cleanName(raw: string): string {
  const value = raw.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  if (!value || value.length > MESSAGE_LIMITS.webhookName) throw invalid(`Give it a name of 1 to ${MESSAGE_LIMITS.webhookName} characters.`, "INVALID_NAME", { reason: "length" });
  const folded = fold(value);
  if (!folded || BADGES.test(value)) throw invalid("That name can't be used: leave out badge symbols.", "INVALID_NAME", { reason: "badge" });
  if (RESERVED.includes(folded) || folded === fold(config.mail.instanceName)) throw invalid("That name is reserved. Choose another.", "INVALID_NAME", { reason: "reserved" });
  const taken = (db.query("SELECT display_name, kind FROM users").all() as Array<{ display_name: string; kind: string }>).find((row) => fold(row.display_name) === folded);
  if (taken) throw invalid(taken.kind === "person" ? "That name is taken by a person on the team." : "That name is taken by an integration on the team.", "INVALID_NAME", { reason: "taken" });
  return value;
}

// ---------------------------------------------------------------- session routes

/** `GET /channels/:ref/webhooks`: managers get every webhook; other readers only the banner's hosts. */
export function channelWebhooks(ref: string, userId: string): ChannelWebhooksResponse {
  const channel = channelRow(ref);
  const level = channelLevel(channel, userId);
  if (!channel || level === "none") throw notFound();
  const switches = { incoming: webhookSwitch("incoming"), outgoing: webhookSwitch("outgoing") };
  const outgoing = { hosts: isDmKind(channel.kind) ? [] : outgoingHosts(channel.id) };
  const canManage = !isDmKind(channel.kind) && levelAtLeast(level, "manage") && canWriteContent(userId);
  if (!canManage) return { webhooks: [], canManage: false, switches, outgoing };
  const rows = db.query("SELECT * FROM message_webhooks WHERE channel_id = ? AND revoked_at IS NULL ORDER BY direction, created_at, id").all(channel.id) as WebhookRow[];
  return { webhooks: views(rows), canManage: true, switches, outgoing };
}

export type CreateInput = ReauthInput & { direction: WebhookDirection; name: string; allowChannelMention?: boolean; url?: string; events?: OutgoingEvent[]; words?: string[] };

/** `POST /channels/:ref/webhooks` → the webhook and, once, its URL (incoming) or secret (outgoing). */
export async function createWebhook(ref: string, userId: string, input: CreateInput, sessionId?: string): Promise<{ webhook: WebhookView; url?: string; secret?: string }> {
  const channel = requireManaged(ref, userId);
  refuseArchivedChannel(channel);
  requireSwitch(input.direction);
  const name = cleanName(input.name);
  const count = (db.query("SELECT COUNT(*) AS count FROM message_webhooks WHERE channel_id = ? AND direction = ? AND revoked_at IS NULL").get(channel.id, input.direction) as { count: number }).count;
  if (count >= MESSAGE_LIMITS.webhooksPerChannel) throw new MessagesError(409, "TOO_MANY_WEBHOOKS", `A channel has at most ${MESSAGE_LIMITS.webhooksPerChannel} ${input.direction} webhooks`);
  let url: URL | null = null;
  let events: OutgoingEvent[] = [];
  let words: string[] = [];
  if (input.direction === "outgoing") {
    if (!input.url) throw invalid("An outgoing webhook needs a URL", "URL_REQUIRED");
    if (input.allowChannelMention) throw invalid("Only incoming webhooks use @channel", "INVALID");
    url = checkOutgoingUrl(input.url);
    events = [...new Set(input.events?.length ? input.events : ["message.created" as const])];
    words = cleanWords(input.words ?? []);
  } else if (input.url || input.events || input.words) {
    throw invalid("An incoming webhook takes a name (and May use @channel) only", "INVALID");
  }
  await requireReauth(userId, input, "messages_webhook_create", sessionId);
  const id = Bun.randomUUIDv7();
  const at = now();
  let token: string | null = null;
  let secret: string | null = null;
  db.transaction(() => {
    if (input.direction === "incoming") {
      token = newToken();
      db.query(`INSERT INTO message_webhooks (id, channel_id, direction, name, created_by, token_hash, token_prefix, allow_channel_mention, created_at, updated_at)
        VALUES (?, ?, 'incoming', ?, ?, ?, ?, ?, ?, ?)`).run(id, channel.id, name, userId, hashToken(token), token.slice(0, 8), input.allowChannelMention ? 1 : 0, at, at);
    } else {
      secret = newSecret();
      db.query(`INSERT INTO message_webhooks (id, channel_id, direction, name, created_by, url, secret_ct, events_json, words_json, created_at, updated_at)
        VALUES (?, ?, 'outgoing', ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, channel.id, name, userId, url!.toString(), sealWebhookSecret(id, secret), JSON.stringify(events), JSON.stringify(words), at, at);
    }
    audit(userId, null, "messages.webhook_created", { webhookId: id, channelId: channel.id, direction: input.direction });
  })();
  const webhook = views([webhookRow(id)!])[0]!;
  if (input.direction === "outgoing") outgoingChanged(channel.id, userId);
  return token ? { webhook, url: incomingUrl(token) } : { webhook, secret: secret! };
}

export type PatchInput = ReauthInput & { name?: string; allowChannelMention?: boolean; paused?: boolean; url?: string; events?: OutgoingEvent[]; words?: string[] };

/** `PATCH /webhooks/:id`: name, @channel (incoming), url/events/words (outgoing), paused. A new URL asks for re-authentication. */
export async function updateWebhook(id: string, userId: string, input: PatchInput, sessionId?: string): Promise<{ webhook: WebhookView }> {
  const { webhook, channel } = requireWebhook(id, userId);
  refuseArchivedChannel(channel);
  const incoming = webhook.direction === "incoming";
  if (incoming && (input.url !== undefined || input.events !== undefined || input.words !== undefined)) throw invalid("An incoming webhook has no URL, events or words", "INVALID");
  if (!incoming && input.allowChannelMention !== undefined) throw invalid("Only incoming webhooks use @channel", "INVALID");
  const name = input.name === undefined ? webhook.name : cleanName(input.name);
  const url = input.url === undefined ? null : checkOutgoingUrl(input.url).toString();
  const events = input.events === undefined ? null : [...new Set(input.events)];
  if (events && !events.length) throw invalid("Choose at least one event", "INVALID_EVENTS");
  const words = input.words === undefined ? null : cleanWords(input.words);
  // Turning it back on needs its switch (D1576).
  if (input.paused === false && webhook.paused_at !== null) requireSwitch(webhook.direction);
  // A new destination is as sensitive as a new webhook (T793); so is letting the URL's holder notify the
  // whole channel (turning "May use @channel" on, review MSG-D L10). Turning it off, pausing and renaming need none.
  const mentionOn = input.allowChannelMention === true && webhook.allow_channel_mention === 0;
  if ((url !== null && url !== webhook.url) || mentionOn) await requireReauth(userId, input, "messages_webhook_update", sessionId);
  const at = now();
  db.transaction(() => {
    db.query(`UPDATE message_webhooks SET name = ?, allow_channel_mention = ?, url = COALESCE(?, url), events_json = COALESCE(?, events_json), words_json = COALESCE(?, words_json), updated_at = ? WHERE id = ?`)
      .run(name, input.allowChannelMention === undefined ? webhook.allow_channel_mention : input.allowChannelMention ? 1 : 0, url, events ? JSON.stringify(events) : null, words ? JSON.stringify(words) : null, at, webhook.id);
    if (input.paused === true && webhook.paused_at === null) db.query("UPDATE message_webhooks SET paused_at = ?, pause_reason = 'manual' WHERE id = ?").run(at, webhook.id);
    if (input.paused === false && webhook.paused_at !== null) db.query("UPDATE message_webhooks SET paused_at = NULL, pause_reason = NULL, failure_streak = 0 WHERE id = ?").run(webhook.id);
    // A new address or Resume: what waits for a retry is due at once (D1577), not at its old retry time.
    if (!incoming && ((url !== null && url !== webhook.url) || (input.paused === false && webhook.paused_at !== null))) makeDue(webhook.id, at);
    audit(userId, null, "messages.webhook_updated", { webhookId: webhook.id, channelId: channel.id, direction: webhook.direction });
  })();
  if (!incoming && url !== null && url !== webhook.url) kickDispatch();
  if (!incoming && ((url !== null && url !== webhook.url) || (input.paused !== undefined && input.paused !== (webhook.paused_at !== null)))) outgoingChanged(channel.id, userId);
  return { webhook: views([webhookRow(webhook.id)!])[0]! };
}

/** `POST /webhooks/:id/rotate`: a new URL (incoming) or secret (outgoing), shown once; the old one stops at once. */
export async function rotateWebhook(id: string, userId: string, input: ReauthInput, sessionId?: string): Promise<{ webhook: WebhookView; url?: string; secret?: string }> {
  const { webhook, channel } = requireWebhook(id, userId);
  refuseArchivedChannel(channel);
  requireSwitch(webhook.direction);
  await requireReauth(userId, input, "messages_webhook_rotate", sessionId);
  const at = now();
  let token: string | null = null;
  let secret: string | null = null;
  db.transaction(() => {
    if (webhook.direction === "incoming") {
      token = newToken();
      db.query("UPDATE message_webhooks SET token_hash = ?, token_prefix = ?, updated_at = ? WHERE id = ?").run(hashToken(token), token.slice(0, 8), at, webhook.id);
    } else {
      secret = newSecret();
      db.query("UPDATE message_webhooks SET secret_ct = ?, updated_at = ? WHERE id = ?").run(sealWebhookSecret(webhook.id, secret), at, webhook.id);
    }
    audit(userId, null, "messages.webhook_rotated", { webhookId: webhook.id, channelId: channel.id, direction: webhook.direction });
  })();
  const view = views([webhookRow(webhook.id)!])[0]!;
  return token ? { webhook: view, url: incomingUrl(token) } : { webhook: view, secret: secret! };
}

/** `DELETE /webhooks/:id`: revoked at once (kept, hidden, until the channel is purged); queued deliveries are dropped. */
export async function revokeWebhook(id: string, userId: string, input: ReauthInput, sessionId?: string): Promise<{ revoked: true }> {
  const { webhook, channel } = requireWebhook(id, userId);
  await requireReauth(userId, input, "messages_webhook_revoke", sessionId);
  db.transaction(() => {
    const at = now();
    // A revoked incoming URL never matches again (the hash is cleared of meaning by `revoked_at`), and its secret is wiped.
    db.query("UPDATE message_webhooks SET revoked_at = ?, updated_at = ?, secret_ct = CASE WHEN direction = 'outgoing' THEN 'revoked' ELSE NULL END WHERE id = ?").run(at, at, webhook.id);
    db.query("UPDATE message_webhook_deliveries SET status = 'failed', error_code = 'revoked', payload = '{}' WHERE webhook_id = ? AND status IN ('queued','sending')").run(webhook.id);
    audit(userId, null, "messages.webhook_revoked", { webhookId: webhook.id, channelId: channel.id, direction: webhook.direction });
  })();
  if (webhook.direction === "outgoing") outgoingChanged(channel.id, userId);
  return { revoked: true };
}

/** `GET /webhooks/:id/deliveries?cursor=`: the delivery log (managers), newest first, 50 a page; no payload, no content (T796). */
export function webhookDeliveries(id: string, userId: string, cursor: string | null): { deliveries: DeliveryView[]; nextCursor: string | null } {
  const { webhook } = requireWebhook(id, userId);
  if (webhook.direction !== "outgoing") return { deliveries: [], nextCursor: null };
  const parsed = cursor ? /^(\d{4}-\d{2}-\d{2}T[0-9:.]{8,16}Z)~([0-9a-f-]{36})$/.exec(cursor) : null;
  if (cursor && !parsed) throw invalid("Invalid cursor", "INVALID_CURSOR");
  const rows = db.query(`SELECT id, webhook_id, event_type, message_id, status, attempts, last_status, error_code, created_at, sent_at, next_at, url_hash, payload = '{}' AS wiped FROM message_webhook_deliveries
    WHERE webhook_id = $id AND ($at = '' OR created_at < $at OR (created_at = $at AND id < $last)) ORDER BY created_at DESC, id DESC LIMIT 51`)
    .all({ id: webhook.id, at: parsed?.[1] ?? "", last: parsed?.[2] ?? "" }) as Array<{ id: string; webhook_id: string; event_type: DeliveryView["type"]; message_id: string | null; status: DeliveryView["status"]; attempts: number; last_status: number | null; error_code: string | null; created_at: string; sent_at: string | null; next_at: string; url_hash: string | null; wiped: number }>;
  const page = rows.slice(0, 50);
  // Send again is offered only when it would work (review MSG-D B2); the payload itself never leaves here.
  const finished = (status: DeliveryView["status"]) => status === "sent" || status === "failed" || status === "dead";
  return {
    deliveries: page.map((row) => ({
      id: row.id, type: row.event_type, status: row.status, attempts: row.attempts, lastStatus: row.last_status, errorCode: row.error_code,
      createdAt: row.created_at, sentAt: row.sent_at, nextAt: row.status === "queued" || row.status === "sending" ? row.next_at : null,
      canResend: finished(row.status) && resendBlock({ ...row, payload: row.wiped ? "{}" : "x" }, webhook) === null
    })),
    nextCursor: rows.length > 50 ? `${page.at(-1)!.created_at}~${page.at(-1)!.id}` : null
  };
}

/** Send again and Test (per person): 10 a minute, so a manager cannot use them to flood a third party (T796). */
const sendAgainWindows = new Map<string, number[]>();
export const SEND_AGAIN_PER_MINUTE = 10;
function sendAgainRetryAfter(userId: string, time = Date.now()) {
  const since = time - 60_000;
  const stamps = (sendAgainWindows.get(userId) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= SEND_AGAIN_PER_MINUTE) {
    sendAgainWindows.set(userId, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + 60_000 - time) / 1000));
  }
  stamps.push(time);
  sendAgainWindows.set(userId, stamps);
  return 0;
}
/** Tests only. */
export const resetWebhookLimits = () => { sendAgainWindows.clear(); incomingWindows.clear(); reauthFailures.clear(); };

/** Queued deliveries of a webhook waiting for a later time (a retry, the per-minute cap) become due now (D1577). */
const makeDue = (webhookId: string, at: string) =>
  db.query("UPDATE message_webhook_deliveries SET next_at = ? WHERE webhook_id = ? AND status = 'queued' AND next_at > ?").run(at, webhookId, at).changes;

/**
 * `POST /webhooks/:id/retry` (D1577): "Retry now": the webhook's waiting deliveries are due at once
 * (managers; charged to the Send again limit). A paused webhook stays paused: Resume sends them.
 */
export function retryWebhookNow(id: string, userId: string): { due: number } {
  const { webhook, channel } = requireWebhook(id, userId);
  if (webhook.direction !== "outgoing") throw invalid("Only outgoing webhooks retry deliveries", "INVALID");
  refuseArchivedChannel(channel);
  requireSwitch("outgoing");
  const wait = sendAgainRetryAfter(userId);
  if (wait) throw new MessagesError(429, "RATE_LIMITED", "Slow down a little.", { retryAfter: wait });
  const due = makeDue(webhook.id, now());
  audit(userId, null, "messages.webhook_retried", { webhookId: webhook.id, channelId: channel.id });
  kickDispatch();
  return { due };
}

let kick: (() => void) | null = null;
/** webhookDispatch.ts registers its "run soon" here (no import cycle). */
export const setDispatchKick = (fn: () => void) => { kick = fn; };
export const kickDispatch = () => kick?.();

/**
 * Whether a stored delivery may be sent again (review MSG-D M4, T796): within the 7-day log, its
 * payload not wiped, made for the webhook's current URL, and its message neither deleted nor changed
 * since (so a message's old text never leaves after a delete or an edit).
 */
type ResendRow = { webhook_id: string; event_type: string; message_id: string | null; payload: string; created_at: string; url_hash: string | null; error_code: string | null };
/** Why a stored delivery cannot be sent again (DELIVERY_EXPIRED's `reason`, review MSG-D B2), or null when it can. */
function resendBlock(row: ResendRow, webhook: WebhookRow): DeliveryExpiredReason | null {
  if (Date.parse(row.created_at) < Date.now() - DELIVERY_RETENTION_DAYS * 86_400_000) return "too_old";
  if (row.message_id && row.event_type !== "message.deleted") {
    const message = db.query("SELECT deleted_at, edited_at, updated_at FROM messages WHERE id = ?").get(row.message_id) as { deleted_at: string | null; edited_at: string | null; updated_at: string | null } | null;
    if (!message || message.deleted_at !== null) return "message_deleted";
    if ((message.edited_at && message.edited_at > row.created_at) || (message.updated_at && message.updated_at > row.created_at)) return "message_edited";
  }
  if (row.error_code === "message_deleted") return "message_deleted";
  if (row.error_code === "superseded") return "message_edited";
  if (!webhook.url || row.url_hash !== urlHash(webhook.url)) return "url_changed";
  return row.payload === "{}" ? "too_old" : null;
}

/** `POST /webhook-deliveries/:id/resend`: the stored payload again as a NEW delivery (a new `webhook-id`), within the 7-day log. */
export function resendDelivery(deliveryId: string, userId: string): { delivery: DeliveryView } {
  const row = /^[0-9a-f-]{36}$/i.test(deliveryId)
    ? db.query("SELECT * FROM message_webhook_deliveries WHERE id = ?").get(deliveryId.toLowerCase()) as (ResendRow & { id: string; event_type: DeliveryView["type"] }) | null
    : null;
  if (!row) throw notFound();
  const { webhook, channel } = requireWebhook(row.webhook_id, userId);
  refuseArchivedChannel(channel);
  requireSwitch("outgoing");
  const blocked = resendBlock(row, webhook);
  if (blocked) throw new MessagesError(409, "DELIVERY_EXPIRED", "This delivery can no longer be sent again", { reason: blocked });
  const wait = sendAgainRetryAfter(userId);
  if (wait) throw new MessagesError(429, "RATE_LIMITED", "Slow down a little.", { retryAfter: wait });
  const id = Bun.randomUUIDv7();
  const at = now();
  db.query(`INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, message_id, payload, next_at, created_at, url_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, webhook.id, row.event_type, row.message_id, row.payload, at, at, row.url_hash);
  audit(userId, null, "messages.webhook_resent", { webhookId: webhook.id, channelId: channel.id, deliveryId: row.id });
  kickDispatch();
  return { delivery: { id, type: row.event_type, status: "queued", attempts: 0, lastStatus: null, errorCode: null, createdAt: at, sentAt: null, nextAt: at, canResend: false } };
}

/** `POST /webhooks/:id/test`: queues a `ping` (no message content). */
export function testWebhook(id: string, userId: string): { delivery: DeliveryView } {
  const { webhook, channel } = requireWebhook(id, userId);
  if (webhook.direction !== "outgoing") throw invalid("Only outgoing webhooks can be tested here", "INVALID");
  refuseArchivedChannel(channel);
  requireSwitch("outgoing");
  const wait = sendAgainRetryAfter(userId);
  if (wait) throw new MessagesError(429, "RATE_LIMITED", "Slow down a little.", { retryAfter: wait });
  const id2 = Bun.randomUUIDv7();
  const at = now();
  const payload = { type: "ping", timestamp: at, data: { channel: { id: channel.id, name: channel.name ?? "", kind: channel.kind }, webhook: { id: webhook.id, name: webhook.name } } };
  db.query(`INSERT INTO message_webhook_deliveries (id, webhook_id, event_type, payload, next_at, created_at, url_hash) VALUES (?, ?, 'ping', ?, ?, ?, ?)`).run(id2, webhook.id, JSON.stringify(payload), at, at, urlHash(webhook.url ?? ""));
  kickDispatch();
  return { delivery: { id: id2, type: "ping", status: "queued", attempts: 0, lastStatus: null, errorCode: null, createdAt: at, sentAt: null, nextAt: at, canResend: false } };
}

/** `GET /admin/webhooks` (admins, D1576): counts per direction; names for public channels only (D73). */
export function adminWebhooks(userId: string): AdminWebhooksResponse {
  const me = account(userId);
  if (!me || me.role !== "admin") throw new MessagesError(403, "ADMIN_ONLY", "Only admins see the webhook overview");
  const counts = db.query(`SELECT w.direction, COUNT(*) AS count FROM message_webhooks w JOIN channels c ON c.id = w.channel_id
    WHERE w.revoked_at IS NULL AND c.deleted_at IS NULL GROUP BY w.direction`).all() as Array<{ direction: WebhookDirection; count: number }>;
  const rows = db.query(`SELECT c.id AS channel_id, c.name AS channel_name, w.name, w.direction, w.url, w.paused_at FROM message_webhooks w JOIN channels c ON c.id = w.channel_id
    WHERE w.revoked_at IS NULL AND c.deleted_at IS NULL AND c.kind = 'public' ORDER BY c.name, w.direction, w.name LIMIT 500`).all() as Array<{ channel_id: string; channel_name: string; name: string; direction: WebhookDirection; url: string | null; paused_at: string | null }>;
  return {
    switches: { incoming: webhookSwitch("incoming"), outgoing: webhookSwitch("outgoing") },
    counts: { incoming: counts.find((row) => row.direction === "incoming")?.count ?? 0, outgoing: counts.find((row) => row.direction === "outgoing")?.count ?? 0 },
    public: rows.map((row) => ({ channelId: row.channel_id, channelName: row.channel_name, webhookName: row.name, direction: row.direction, host: row.url ? hostOf(row.url) || null : null, paused: row.paused_at !== null }))
  };
}

// ---------------------------------------------------------------- the public incoming URL (D1574)

/** Posts a minute per incoming webhook. */
const incomingWindows = new Map<string, number[]>();
function incomingRetryAfter(webhookId: string, time = Date.now()) {
  const since = time - 60_000;
  if (incomingWindows.size > 5000) for (const [key, stamps] of incomingWindows) if ((stamps.at(-1) ?? 0) <= since) incomingWindows.delete(key);
  const stamps = (incomingWindows.get(webhookId) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= MESSAGE_LIMITS.incomingPerMinute) {
    incomingWindows.set(webhookId, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + 60_000 - time) / 1000));
  }
  stamps.push(time);
  incomingWindows.set(webhookId, stamps);
  return 0;
}

export const INCOMING_BODY_MAX_BYTES = 64 * 1024;
const word = (c: Context<AppEnv>, status: 200 | 400 | 413 | 429, text: string, headers: Record<string, string> = {}) =>
  new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...headers } });

/**
 * Look-alike letters from other scripts as the Latin letter they imitate (after lower-casing), and the
 * digits and marks that pass for letters: a small skeleton table in the spirit of Unicode's
 * confusables (review MSG-D L7), enough that "Аdmin" (Cyrillic А) or "Pаnkaj" fold to a Latin name.
 */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  "а": "a", "в": "b", "е": "e", "ё": "e", "г": "r", "һ": "h", "н": "h", "і": "l", "ї": "l", "ј": "j", "к": "k", "ӏ": "l", "м": "m", "о": "o", "р": "p",
  "с": "c", "ԁ": "d", "т": "t", "у": "y", "ү": "y", "х": "x", "ѕ": "s", "ԛ": "q", "ԝ": "w", "ь": "b", "п": "n", "з": "3", "ɡ": "g",
  // Greek
  "α": "a", "β": "b", "γ": "y", "ε": "e", "ζ": "z", "η": "n", "ι": "l", "κ": "k", "μ": "m", "ν": "v", "ο": "o", "ρ": "p", "τ": "t", "υ": "u",
  "χ": "x", "ω": "w", "ϲ": "c", "ϳ": "j",
  // Latin look-alikes and digits
  "ı": "l", "ɩ": "l", "i": "l", "|": "l", "1": "l", "0": "o", "ø": "o", "ß": "ss", "ł": "l", "đ": "d", "ħ": "h"
};
/** Folded for comparison: NFKC, diacritics and case gone, look-alikes as Latin, separators as one space. */
const fold = (value: string) => value.normalize("NFKC").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/./gu, (char) => CONFUSABLES[char] ?? char).replace(/rn/g, "m").replace(/vv/g, "w").replace(/[\s._-]+/g, " ").trim();
/** Controls, zero-width characters, bidi controls, fillers and joiners (stripped before anything else). */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f­͏؜ᅟᅠ឴឵᠋-᠏​-‏‪-‮⁠-⁯ㅤ︀-️﻿ﾠ]/g;
const BADGES = /[✓✔☑✅\u{1F916}\u{1F6E1}]/u;
/**
 * MSG-E (T802): whether a folded name is an agent's (agents in the Bin too: they may come back). Checked
 * for the per-post `username` override, which anyone holding the URL sends; the webhook's own name is a
 * manager's re-authenticated choice and always shows the BOT badge.
 */
const agentNameTaken = (folded: string) => (db.query("SELECT name FROM agents").all() as Array<{ name: string }>).some((row) => fold(row.name) === folded);
/** Names a webhook may never post under (folded), besides people's, integrations' and the channel's other webhooks'. */
const RESERVED = ["system", "nook", "admin", "administrator", "moderator", "support", "security", "everyone", "channel", "here"].map(fold);

/**
 * A `username` override (D1574, T791, review MSG-D L7): trimmed, at most 80 characters, no invisible
 * or bidi characters, never a team member's or integration's name, another webhook's of the channel,
 * a reserved name ("System", "Nook", "Admin"… and this instance's name), "bot" or a badge glyph, all
 * compared folded (case, diacritics, NFKC, look-alike letters). The BOT badge stays the main control.
 * Null: use the webhook's own name.
 */
export function vetUsername(raw: string | null, scope: { channelId?: string; webhookId?: string } = {}): string | null {
  if (!raw) return null;
  const name = raw.normalize("NFKC").replace(INVISIBLE, "").replace(/\s+/g, " ").trim();
  if (!name || name.length > MESSAGE_LIMITS.webhookName) return null;
  const folded = fold(name);
  if (!folded || /(^| )bot( |$)/.test(folded) || /\[bot\]/i.test(name) || BADGES.test(name)) return null;
  if (RESERVED.includes(folded) || folded === fold(config.mail.instanceName)) return null;
  const taken = (db.query("SELECT display_name FROM users").all() as Array<{ display_name: string }>).some((row) => fold(row.display_name) === folded);
  if (taken || agentNameTaken(folded)) return null;
  const hooks = scope.channelId ? db.query("SELECT name FROM message_webhooks WHERE channel_id = ? AND id <> ? AND revoked_at IS NULL").all(scope.channelId, scope.webhookId ?? "") as Array<{ name: string }> : [];
  return hooks.some((row) => fold(row.name) === folded) ? null : name;
}

type IncomingRow = WebhookRow & { channel_kind: string };

/** Reads the body (64 KiB at most) as JSON or as a form's `payload` field; null when it is neither. */
async function readIncoming(request: Request): Promise<{ value: unknown } | "too_large" | null> {
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json" && type !== "application/x-www-form-urlencoded") return null;
  let bytes: Uint8Array;
  try {
    bytes = await readBoundedBody(request, INCOMING_BODY_MAX_BYTES);
  } catch (error) {
    if (error instanceof HTTPException && error.status === 413) return "too_large";
    return null;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
  if (type === "application/x-www-form-urlencoded") {
    const payload = new URLSearchParams(text).get("payload");
    if (payload === null) return null;
    text = payload;
  }
  if (jsonTooDeep(text)) return null;
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return null;
  }
}

/**
 * `POST /api/public/messages/hooks/:token` (D1574, T790, T791): `200 ok` or a short error word, never
 * anything read from the instance. Unknown, revoked, paused, switched off, a blocked creator, an
 * archived or binned channel: the one public 404 (unknown tokens also charge the per-address limit).
 */
export async function incomingHook(c: Context<AppEnv>): Promise<Response> {
  const token = c.req.param("token") ?? "";
  const address = clientIp(c);
  const hidden = () => {
    // Guessing costs the address its public page budget (T790).
    const wait = publicLimit("page", address);
    if (wait) return word(c, 429, "rate_limited", { "Retry-After": String(wait) });
    return publicNotFound(c);
  };
  if (!TOKEN_PATTERN.test(token)) return hidden();
  const row = db.query(`SELECT w.*, wc.kind AS channel_kind FROM message_webhooks w JOIN channels wc ON wc.id = w.channel_id
    WHERE w.token_hash = ? AND w.direction = 'incoming' AND ${ACTIVE_WEBHOOK_SQL}`).get(hashToken(token)) as IncomingRow | null;
  if (!row || !webhookSwitch("incoming")) return hidden();
  const wait = incomingRetryAfter(row.id);
  if (wait) return word(c, 429, "rate_limited", { "Retry-After": String(wait) });
  const body = await readIncoming(c.req.raw);
  if (body === "too_large") return word(c, 413, "too_large");
  if (!body) return word(c, 400, "invalid_payload");
  const mapped = mapSlackPayload(body.value, { allowChannelMention: row.allow_channel_mention === 1, channelId: row.channel_id });
  if (!mapped) return word(c, 400, "invalid_payload");
  if (!mapped.markdown.trim() && !mapped.blocks.length) return word(c, 400, "no_text");
  const channel = channelRow(row.channel_id);
  if (!channel) return hidden();
  const name = vetUsername(mapped.username, { channelId: row.channel_id, webhookId: row.id }) ?? row.name;
  const emoji = mapped.iconEmoji ? fullSetKey(mapped.iconEmoji) : null;
  postAsWebhook(row, channel, { markdown: mapped.markdown, blocks: mapped.blocks.length ? mapped.blocks : null, droppedParts: mapped.droppedParts, channelMention: mapped.channelMention, name, emoji });
  return word(c, 200, "ok");
}

/**
 * The message itself (D1574): authored by the webhook (`author_user_id` NULL, `webhook_id`), indexed
 * for search, never mentioning anyone, notifying only for an allowed @channel (with each member's
 * level and mute). Never sent to outgoing webhooks (outgoing.ts skips webhook-authored rows).
 */
export function postAsWebhook(hook: WebhookRow, channel: ChannelRow, input: { markdown: string; blocks: import("../../shared/messageBlocks").MessageBlock[] | null; droppedParts: number; channelMention: boolean; name: string; emoji: string | null }) {
  const id = Bun.randomUUIDv7();
  write((events) => {
    const seq = nextSeq();
    const at = now();
    const text = fallbackText(input.markdown, input.blocks);
    db.query(`INSERT INTO messages (id, seq, channel_id, author_kind, author_user_id, body_md, blocks_json, text_fallback, created_at, has_link, webhook_id, webhook_name, webhook_emoji, dropped_parts)
      VALUES (?, ?, ?, 'user', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, seq, channel.id, input.markdown, input.blocks ? JSON.stringify(input.blocks) : null, text, at, hasLink(input.markdown, text) ? 1 : 0, hook.id, input.name, input.emoji, Math.min(input.droppedParts, 100_000));
    indexMessage(seq, text, true);
    db.query("UPDATE channels SET last_seq = ? WHERE id = ?").run(seq, channel.id);
    db.query("UPDATE message_webhooks SET last_used_at = ? WHERE id = ?").run(at, hook.id);
    events.push({ channelId: channel.id, type: "message.created", messageId: id, actorId: null });
    if (input.channelMention) {
      const members = (db.query("SELECT m.user_id FROM channel_members m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE m.channel_id = ?").all(channel.id) as Array<{ user_id: string }>).map((row) => row.user_id);
      const insert = db.query("INSERT OR IGNORE INTO message_mentions (message_id, user_id, kind) VALUES (?, ?, 'channel')");
      for (const member of members) insert.run(id, member);
      notifyMessage({ channel, row: { id, seq, channel_id: channel.id, thread_root_id: null, broadcast: 0 }, authorId: null, authorName: input.name, mentions: members.map((userId) => ({ userId, kind: "channel" as const })), fresh: true, mentionsOnly: true });
      for (const member of members) events.push({ channelId: channel.id, type: "read.updated", actorId: null, targetUserId: member });
    }
  });
  return id;
}
