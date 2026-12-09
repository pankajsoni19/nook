import { audit, db, now } from "../db";
import { findButton, parseMessageBlocks, type MessageBlock } from "../../shared/messageBlocks";
import { MESSAGE_LIMITS } from "../../shared/messages";
import { account, levelAtLeast } from "./access";
import { indexMessage } from "./search";
import {
  fallbackText, forwardText, hasLink, invalid, MessagesError, messageRow, messageView, notFound, parseForward, refuseArchived, requireMessage, trimBody, write,
  type Actor, type MessageRow
} from "./service";

/**
 * Interactive cards (docs/plan/MESSAGES.md §9.1, D1570, D1571, T787, T788).
 *
 * - A click names a message and a button's `actionId`, nothing else: the server finds the button in
 *   the STORED card and writes one `block_action` event addressed to the card's author (the key's
 *   owner, a person or an integration), with the stored `value` and the clicker. Only that identity's
 *   keys that still reach the conversation see it (keyFeed.ts); the web app's stream and outgoing
 *   webhooks never do. Anything that is not a live, key-posted message holding that button, or that
 *   the clicker cannot post in, is the same 404.
 * - `update_message`: a key replaces the text and/or card of a message its OWN owner posted through a
 *   key (any key of that owner). Never one typed in the app, another identity's, or a webhook's; never
 *   a delete. No "(edited)" mark (`edited_at` untouched; `updated_at` set) and no new notifications.
 */

const windows = new Map<string, number[]>();
/** Charges one hit to a sliding window; the seconds to wait when it is full, else 0. */
function charge(key: string, max: number, windowMs: number, time = Date.now()) {
  const since = time - windowMs;
  if (windows.size > 5000) for (const [name, stamps] of windows) if ((stamps.at(-1) ?? 0) <= since) windows.delete(name);
  const stamps = (windows.get(key) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= max) {
    windows.set(key, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + windowMs - time) / 1000));
  }
  stamps.push(time);
  windows.set(key, stamps);
  return 0;
}
/** Tests only. */
export const resetCardLimits = () => { windows.clear(); };

const blocksOf = (row: Pick<MessageRow, "blocks_json">): MessageBlock[] | null => {
  if (!row.blocks_json) return null;
  try {
    const parsed = parseMessageBlocks(JSON.parse(row.blocks_json));
    return parsed.ok ? parsed.blocks : null;
  } catch {
    return null;
  }
};

/** Whether a message is a card a key posted (the only kind that may carry buttons, D1570). */
const keyPosted = (row: MessageRow) => row.author_kind === "user" && row.via_key_id !== null && row.author_user_id !== null && !row.webhook_id && row.deleted_at === null;

/** `POST /api/messages/messages/:id/actions {actionId}` (D1570): records a click for the card's author. */
export function clickAction(userId: string, messageId: string, actionId: string): { ok: true; sentTo: string } {
  let found: ReturnType<typeof requireMessage>;
  try {
    found = requireMessage(messageId, userId);
  } catch {
    throw notFound();
  }
  const { message, channel, level } = found;
  // Not a member who may post, a deleted message, one a person typed, or no such button: one answer (T787).
  if (!levelAtLeast(level, "post") || !keyPosted(message)) throw notFound();
  const button = findButton(blocksOf(message), actionId);
  if (!button) throw notFound();
  refuseArchived(channel);
  const author = account(message.author_user_id!);
  if (!author) throw notFound();
  const wait = Math.max(
    charge(`person:${userId}`, MESSAGE_LIMITS.actionClicksPerPerson, MESSAGE_LIMITS.actionClicksPersonWindowMs),
    charge(`message:${message.id}`, MESSAGE_LIMITS.actionClicksPerMessage, MESSAGE_LIMITS.actionClicksMessageWindowMs)
  );
  if (wait) throw new MessagesError(429, "RATE_LIMITED", "Slow down a little.", { retryAfter: wait });
  write((events) => {
    // The value is the stored card's (never the browser's); the event has one addressee, the card's author.
    events.push({
      channelId: channel.id, type: "block_action", messageId: message.id, actorId: userId, targetUserId: author.id,
      detail: { actionId: button.actionId, value: button.value ?? "" }
    });
  });
  return { ok: true, sentTo: author.display_name };
}

/**
 * `update_message` (D1571): replaces the text and/or the card of a message the key's owner posted
 * through a key. `markdown` (when given) must not be blank; `blocks: []` removes the card.
 */
export function updateKeyMessage(actor: Required<Actor>, messageId: string, input: { markdown?: string; blocks?: unknown }) {
  const { message, channel, level } = requireMessage(messageId, actor.userId);
  if (!levelAtLeast(level, "post")) throw notFound();
  if (!keyPosted(message) || message.author_user_id !== actor.userId) {
    throw new MessagesError(403, "NOT_AUTHOR", "A key can update only messages its owner posted with a key");
  }
  refuseArchived(channel);
  const markdown = input.markdown === undefined ? message.body_md : trimBody(input.markdown);
  if (input.markdown !== undefined && !markdown.trim()) throw invalid("text cannot be blank", "EMPTY");
  if (markdown.length > MESSAGE_LIMITS.body) throw invalid(`Messages are at most ${MESSAGE_LIMITS.body} characters`, "TOO_LONG");
  let blocks = blocksOf(message);
  if (input.blocks !== undefined) {
    const parsed = parseMessageBlocks(input.blocks ?? []);
    if (!parsed.ok) throw invalid("Invalid blocks", "INVALID_BLOCKS", { details: parsed.issues });
    blocks = parsed.blocks.length ? parsed.blocks : null;
  }
  const blocksJson = blocks ? JSON.stringify(blocks) : null;
  // A key's answer carries no previews (key tools drop them, D1587; MSG-E fixes B6).
  if (markdown === message.body_md && blocksJson === message.blocks_json) return { message: messageView(message, actor.userId, { previews: false }), changed: false };
  write((events) => {
    const forward = parseForward(message.forward_json);
    const text = [fallbackText(markdown, blocks), forward ? forwardText(forward) : ""].filter(Boolean).join("\n\n").slice(0, 110_000);
    db.query("UPDATE messages SET body_md = ?, blocks_json = ?, text_fallback = ?, has_link = ?, updated_at = ? WHERE id = ?")
      .run(markdown, blocksJson, text, hasLink(markdown, text, forward?.markdown ?? "") ? 1 : 0, now(), message.id);
    indexMessage(message.seq, text);
    // Mentions are left as they were: an update notifies nobody new (D1571).
    events.push({ channelId: channel.id, type: "message.updated", messageId: message.id, actorId: actor.userId });
    audit(actor.userId, null, "messages.message_updated", { channelId: channel.id, messageId: message.id });
  });
  return { message: messageView(messageRow(message.id)!, actor.userId, { previews: false }), changed: true };
}
