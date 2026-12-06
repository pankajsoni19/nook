import { OUTGOING_BREAKER_FAILURES, type DeliveryExpiredReason, type DeliveryView, type OutgoingEvent, type UrlRefusedReason, type WebhookView } from "../../shared/messageWebhooks";
import { hostList, outgoingBannerText } from "./bannerModel";

export { hostList, outgoingBannerText, showsOutgoingBanner } from "./bannerModel";

/**
 * Webhooks in channel details → Integrations, the private channel's banner, and the delivery log
 * (docs/plan/MESSAGES.md §9.3–9.5, D1574–D1576): the words and the rules, pure. Integrations.tsx and
 * MessagesApp.tsx draw them.
 */

export type SwitchState = { incoming: boolean; outgoing: boolean };

/** What a webhook's state reads as in its row. */
export function webhookStateLabel(webhook: Pick<WebhookView, "direction" | "active" | "paused" | "pauseReason" | "failureStreak">, switches: SwitchState): { text: string; tone: "ok" | "paused" | "stopped" | "off" } {
  if (!switches[webhook.direction]) return { text: "Off for this workspace", tone: "off" };
  if (webhook.paused) {
    if (webhook.pauseReason === "gone") return { text: "Stopped: the receiver answered 410 Gone", tone: "stopped" };
    if (webhook.pauseReason === "failures") return { text: `Paused after failures (${webhook.failureStreak})`, tone: "paused" };
    return { text: webhook.direction === "outgoing" ? "Paused by you" : "Paused", tone: "paused" };
  }
  if (!webhook.active) return { text: "Stopped: its creator's account is blocked", tone: "stopped" };
  return { text: "Active", tone: "ok" };
}

/** The URL's prefix as a row shows it: "…/hooks/ab12cd34…". */
export const incomingPrefixLabel = (prefix: string | null) => prefix ? `…/hooks/${prefix}…` : "…/hooks/…";

/** The read-only summary members see (managers see the lists): what leaves the channel, if anything. */
export function membersSummary(hosts: readonly string[]): string {
  return outgoingBannerText(hosts) ?? "Nothing sends this channel's messages to other services.";
}

/** The managers' one-line count above the lists: "1 incoming webhook · sends to hooks.example.com". */
export function managersSummary(webhooks: readonly Pick<WebhookView, "direction">[], hosts: readonly string[]): string {
  const incoming = webhooks.filter((hook) => hook.direction === "incoming").length;
  const outgoing = webhooks.filter((hook) => hook.direction === "outgoing").length;
  const parts = [
    incoming ? `${incoming} incoming ${incoming === 1 ? "webhook" : "webhooks"}` : null,
    outgoing ? (hosts.length ? `sends to ${hosts.length > 2 ? `${hosts.length} services` : hostList(hosts)}` : `${outgoing} outgoing ${outgoing === 1 ? "webhook" : "webhooks"}`) : null
  ].filter(Boolean);
  if (!parts.length) return "No webhooks yet.";
  const line = parts.join(" · ");
  return line[0]!.toUpperCase() + line.slice(1);
}

/** The switch-off line where a direction's Add button would be. */
export function switchOffText(direction: "incoming" | "outgoing", admin: boolean): string {
  const what = direction === "incoming" ? "Incoming webhooks are" : "Outgoing webhooks are";
  return admin ? `${what} switched off for this workspace. You can switch them on in Settings → Workspace.` : `${what} switched off for this workspace. An admin can switch them on in Settings → Workspace.`;
}

/**
 * Copies text: the clipboard when this page may use it (https, localhost), else "manual" (plain http has
 * no `navigator.clipboard`): the caller selects the text and says "Press Ctrl+C" (review MSG-D C).
 */
export async function copyText(value: string): Promise<"copied" | "manual"> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard as Clipboard | undefined;
  if (!clipboard?.writeText) return "manual";
  try { await clipboard.writeText(value); return "copied"; } catch { return "manual"; }
}
/** "Ctrl" or "⌘", for the copy hint. */
export const shortcutKey = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";

/** The curl example on the incoming URL's screen (the URL is shown once; the example uses it as given). */
export const curlExample = (url: string) => `curl -X POST -H 'Content-Type: application/json' \\\n  -d '{"text": "Hello"}' \\\n  '${url}'`;

/** The plain statement on the outgoing form: what is sent (all of it, review MSG-D B3), and to whom. */
export function outgoingStatement(channelName: string, host: string | null): string {
  return `Every matching message in #${channelName} is sent to ${host ?? "the address above"}: its text, who wrote it, the channel's name, and the names, types and sizes of its files (not the files themselves). Members will see a notice.`;
}

/** URL_REFUSED's reasons in words (the server sends the same; the client words them when it has the reason). */
export const URL_REFUSED_TEXT: Record<UrlRefusedReason, string> = {
  not_https: "Use an https:// address.",
  private_address: "This address is inside your network. An admin must allow it first.",
  this_instance: "This address points at this Nook.",
  invalid: "Enter a full address, starting with https://",
  credentials: "Leave the name and password out of the address."
};
/**
 * What an admin is told under "How to allow it" (managers never see configuration names): the server's
 * operator lists the host, as docs/OPERATIONS.md says (linked: Nook serves no docs pages of its own).
 */
export const ALLOW_INTERNAL_HELP = "The server's operator lists the host in MESSAGES_WEBHOOK_ALLOWED_HOSTS and restarts Nook.";
export const ALLOW_INTERNAL_DOCS = "https://github.com/pankajsoni19/nook/blob/main/docs/OPERATIONS.md#messages-outgoing-webhooks-to-internal-addresses";

/** DELIVERY_EXPIRED's reasons in words (review MSG-D B2). */
export const DELIVERY_EXPIRED_TEXT: Record<DeliveryExpiredReason, string> = {
  too_old: "Not sent again: it is older than 7 days.",
  message_deleted: "Not sent again: the message was deleted.",
  message_edited: "Not sent again: the message was edited.",
  url_changed: "Not sent again: the address changed since."
};

/** A destination URL as typed: its host when it looks usable, else why not (the server checks it again). */
export function checkDestination(value: string): { host: string | null; problem: string | null } {
  const text = value.trim();
  if (!text) return { host: null, problem: "Enter the address to send to." };
  let url: URL;
  try { url = new URL(text); } catch { return { host: null, problem: "Enter a full address, starting with https://" }; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { host: null, problem: "The address must start with https://" };
  if (url.username || url.password) return { host: null, problem: "Leave the name and password out of the address." };
  if (!url.hostname) return { host: null, problem: "Enter a full address, starting with https://" };
  if (text.length > 2048) return { host: null, problem: "The address is too long." };
  return { host: url.hostname.toLowerCase(), problem: null };
}

/** The words chips: trimmed, lower case, unique, at most 10 of at most 50 characters each. */
export const WORDS_MAX = 10;
export const WORD_LENGTH_MAX = 50;
export function addWords(current: readonly string[], typed: string): { words: string[]; problem: string | null } {
  const next = [...current];
  for (const raw of typed.split(/[,\n]/)) {
    const word = raw.trim().toLowerCase();
    if (!word || next.includes(word)) continue;
    if (word.length > WORD_LENGTH_MAX) return { words: next, problem: `A word can have at most ${WORD_LENGTH_MAX} characters.` };
    if (next.length >= WORDS_MAX) return { words: next, problem: `At most ${WORDS_MAX} words.` };
    next.push(word);
  }
  return { words: next, problem: null };
}

export const EVENT_LABELS: Record<OutgoingEvent, string> = { "message.created": "New messages", "message.updated": "Edited messages", "message.deleted": "Deleted messages" };

/** What the webhook's state means for its queued deliveries (the log's context). */
export type DeliveryContext = { paused: boolean; failureStreak: number };

/**
 * A delivery's status in plain words (review MSG-D B1, B2): "Sent (answer 200)", "Waiting to retry
 * (attempt 2, next in 9 min) · last answer 500", "Waiting for an earlier delivery" (the short breaker,
 * D1577), "Waiting: the webhook is paused", "Gave up after 6 attempts (last answer 500)", "Not sent:
 * the message was deleted".
 */
export function deliveryStatusLabel(delivery: Pick<DeliveryView, "status" | "attempts" | "lastStatus" | "errorCode" | "nextAt">, now = Date.now(), context: DeliveryContext | boolean = false): { text: string; tone: "ok" | "wait" | "error" } {
  const { paused, failureStreak } = typeof context === "boolean" ? { paused: context, failureStreak: 0 } : context;
  const last = delivery.lastStatus ? `last answer ${delivery.lastStatus}` : delivery.errorCode ? `last: ${errorWords(delivery.errorCode)}` : "";
  if (delivery.status === "sent") return { text: delivery.lastStatus ? `Sent (answer ${delivery.lastStatus})` : "Sent", tone: "ok" };
  if (delivery.status === "dead") {
    if (delivery.lastStatus === 410) return { text: "Stopped: the receiver answered 410 Gone", tone: "error" };
    return { text: `Gave up after ${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"}${last ? ` (${last})` : ""}`, tone: "error" };
  }
  if (delivery.status === "failed") {
    const words = delivery.errorCode ? FAILED_WORDS[delivery.errorCode] : undefined;
    if (words) return { text: words, tone: "error" };
    if (delivery.lastStatus) return { text: `Refused (answer ${delivery.lastStatus})`, tone: "error" };
    return { text: `Failed${delivery.errorCode ? ` (${errorWords(delivery.errorCode)})` : ""}`, tone: "error" };
  }
  if (delivery.status === "sending") return { text: "Sending…", tone: "wait" };
  // The webhook is paused (by you, after failures, a 410, or its switch is off): queued deliveries wait, untried.
  if (paused) return { text: `Waiting: the webhook is paused${last ? ` · ${last}` : ""}`, tone: "wait" };
  const due = delivery.nextAt ? Date.parse(delivery.nextAt) - now : 0;
  if (delivery.attempts === 0) {
    // D1577: after 3 failures in a row, new deliveries wait behind the oldest failing one's next retry.
    if (failureStreak >= OUTGOING_BREAKER_FAILURES) return { text: "Waiting for an earlier delivery", tone: "wait" };
    return { text: due > 1000 ? `Queued (next in ${untilLabel(delivery.nextAt!, now)})` : "Queued", tone: "wait" };
  }
  return { text: `Waiting to retry (attempt ${delivery.attempts + 1}, ${due > 1000 ? `next in ${untilLabel(delivery.nextAt!, now)}` : "now"})${last ? ` · ${last}` : ""}`, tone: "wait" };
}

/** Failed rows whose code says it all. */
const FAILED_WORDS: Record<string, string> = {
  message_deleted: "Not sent: the message was deleted",
  superseded: "Not sent: the message was edited",
  revoked: "Not sent: the webhook was removed",
  secret_unreadable: "Not sent: the signing secret could not be read",
  URL_REFUSED: "Not sent: the address was refused",
  PRIVATE_ADDRESS: "Not sent: the address is inside the network and not allowed"
};

const errorWords = (code: string) => code === "timeout" || code === "TIMEOUT" ? "timed out" : code === "NETWORK" ? "no connection" : code === "DNS_FAILED" ? "address not found" : code.replace(/^http_/, "answer ").replace(/_/g, " ").toLowerCase();

/** Whether a row waits for something (Retry now makes it due at once). */
export const deliveryWaits = (delivery: Pick<DeliveryView, "status" | "attempts" | "nextAt">, now = Date.now()) =>
  delivery.status === "queued" && (delivery.attempts > 0 || (delivery.nextAt !== null && Date.parse(delivery.nextAt) - now > 1000));

/** The log row's time: date and time ("6 Dec, 10:05"); `sentAt` too when it was sent. */
export function deliveryTimeLabel(iso: string, now = Date.now()): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleString(undefined, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit" });
}

/** "in 9 min", "in 40 s", "in 2 h". */
export function untilLabel(at: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((Date.parse(at) - now) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.round(minutes / 60)} h`;
}

export const DELIVERY_EVENT_LABELS: Record<DeliveryView["type"], string> = { "message.created": "New message", "message.updated": "Edited", "message.deleted": "Deleted", ping: "Test" };

/** The delivery log refreshes itself this often while it is open and the tab is visible. */
export const DELIVERY_POLL_MS = 10_000;

/** A management request refused, in words (the re-auth codes are the dialog's own). */
export function webhookErrorText(code: string | null, status: number | null, message: string | null, retryAfter: number | null = null, reason: string | null = null): string {
  if (code === "DELIVERY_EXPIRED" && reason && reason in DELIVERY_EXPIRED_TEXT) return DELIVERY_EXPIRED_TEXT[reason as DeliveryExpiredReason];
  if (code === "URL_REFUSED" && reason && reason in URL_REFUSED_TEXT) return URL_REFUSED_TEXT[reason as UrlRefusedReason];
  if (code === "INVALID_NAME" && reason && reason !== "length" && message) return message;
  switch (code) {
    case "REAUTH_FAILED": return "That password or code is not right. Try again.";
    case "GOOGLE_REAUTH_REQUIRED": return "Confirm with Google first, then try again.";
    case "REAUTH_UNAVAILABLE": return "This account cannot confirm changes here: it has no password on this Nook and no linked Google account.";
    case "NOT_MANAGER": return "Only the channel's managers and owners can change its integrations.";
    case "READ_ONLY": return "Your role can read but not change anything.";
    case "WEBHOOKS_CHANNELS_ONLY": return "Webhooks work in channels only, not in direct messages.";
    case "WEBHOOKS_OFF": return "An admin switched this kind of webhook off for the workspace (Settings → Workspace).";
    case "CHANNEL_ARCHIVED": return "This channel is archived: unarchive it to change its integrations.";
    case "TOO_MANY_WEBHOOKS": return "A channel can have at most 10 webhooks of each kind. Remove one first.";
    case "DELIVERY_EXPIRED": return "This delivery can no longer be sent again.";
    case "INVALID_NAME": return "Give it a name of 1 to 80 characters.";
    case "INVALID_WORDS": return `Up to ${WORDS_MAX} words of at most ${WORD_LENGTH_MAX} characters.`;
    case "URL_REQUIRED": return "Enter the address to send to.";
    // An older server's words may name configuration: never shown to a manager.
    case "URL_REFUSED": return message && !/[A-Z]{2,}_[A-Z_]+/.test(message) ? message : "That address can't be used.";
    case "RATE_LIMITED": return retryAfter ? `Too many tries. Try again in ${retryAfter} ${retryAfter === 1 ? "second" : "seconds"}.` : "Too many tries. Try again in a moment.";
    default:
      if (status === 404) return "This webhook is no longer available.";
      if (status === null) return "Couldn't reach Nook. Try again.";
      if (status >= 500) return "The server did not answer. Try again in a moment.";
      return message ?? "That did not work. Try again.";
  }
}

/** Codes that belong to the confirm-it's-you step (the dialog stays on it). */
export const isReauthCode = (code: string | null) => code === "REAUTH_FAILED" || code === "GOOGLE_REAUTH_REQUIRED" || code === "REAUTH_UNAVAILABLE";

/** Settings → Workspace (D1576): "2 incoming and 1 outgoing webhooks in use." */
export function webhookCountsLine(counts: { incoming: number; outgoing: number }): string {
  if (!counts.incoming && !counts.outgoing) return "No webhooks in use yet.";
  const total = counts.incoming + counts.outgoing;
  return `${counts.incoming} incoming and ${counts.outgoing} outgoing ${total === 1 ? "webhook" : "webhooks"} in use.`;
}

/** The webhooks in private channels, as a count only (admins do not see private channels, D73), or null. */
export function privateWebhooksLine(data: { counts: { incoming: number; outgoing: number }; public: readonly unknown[] }): string | null {
  const hidden = data.counts.incoming + data.counts.outgoing - data.public.length;
  if (hidden <= 0) return null;
  return data.public.length ? `And ${hidden} in private channels.` : `${hidden === 1 ? "It is" : "All of them are"} in private channels, which are not listed here.`;
}
