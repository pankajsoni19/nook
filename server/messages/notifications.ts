import { changedRows, db, now } from "../db";
import { notify } from "../notify";
import { WINDOW_MS } from "../mail/outbox";
import { layout, paragraph } from "../mail/layout";
import { defineTemplate } from "../mail/templates/types";
import { activityFooter, personName } from "../mail/templates/common";
import { appLink } from "../mail/links";
import type { RegisteredMailTemplate } from "../mail/registry";
import { effectiveNotifyLevel, isDmKind, messagePath, threadPath, type NotifyLevel } from "../../shared/messages";
import { channelLevel, type ChannelRow } from "./access";

/**
 * Messages notifications (docs/plan/MESSAGES.md §7.4, D1539, T773, T774): bell, push and mail through
 * the shipped `notify()`, called inside the message's own transaction.
 *
 * Reasons: a direct @mention, an allowed `@channel`, any message in a DM or group DM (to the other
 * members), a reply in a thread one follows (followers not already told by a mention). Never the
 * author, blocked people or integrations (`notify` skips them), and only people who can read the
 * conversation now (mentions are stored for members only, followers are checked here).
 *
 * One unread bell row per conversation (`messages:c:<channelId>`) or thread (`messages:t:<rootId>`):
 * a new message updates it instead of adding another (T774). Titles hold the author's name and the
 * conversation's name only, never message text (T505, T773). Reading the conversation or thread, or
 * posting in it, marks its rows read (`clearBell`).
 *
 * Mail (`messages.unread`, category `messages`, on by default): queued with the activity window and
 * coalesced per recipient and conversation or thread; the payload holds ids only and is re-resolved as
 * the recipient when it is sent: skipped when already read, when the message is gone, or when they can
 * no longer read the conversation. No message text in mail in MSG-B.
 */

export const MESSAGES_MAIL_TEMPLATE = "messages.unread";
export type MessagesNotifyReason = "mention" | "channel" | "dm" | "thread" | "message";

type PostedRow = { id: string; seq: number; channel_id: string; thread_root_id: string | null; broadcast: number };

/** `#general`, or "a direct message" / "a group conversation" (never the people's names in a title). */
export const conversationWords = (channel: Pick<ChannelRow, "kind" | "name">) =>
  channel.kind === "dm" ? "a direct message" : channel.kind === "group_dm" ? "a group conversation" : `#${channel.name ?? ""}`;

const isThreadReply = (row: Pick<PostedRow, "thread_root_id" | "broadcast">) => row.thread_root_id !== null && row.broadcast === 0;

/** The bell row key a message's notifications share (one per conversation, or per thread for a reply kept in it). */
export const bellKey = (row: Pick<PostedRow, "channel_id" | "thread_root_id" | "broadcast">) =>
  isThreadReply(row) ? `messages:t:${row.thread_root_id}` : `messages:c:${row.channel_id}`;

const hrefOf = (channel: Pick<ChannelRow, "name" | "short_id">, row: Pick<PostedRow, "id" | "thread_root_id">) =>
  row.thread_root_id ? threadPath(channel.name, channel.short_id, row.thread_root_id) : messagePath(channel.name, channel.short_id, row.id);

const titleFor = (reason: MessagesNotifyReason, author: string, channel: Pick<ChannelRow, "kind" | "name">) => {
  const where = conversationWords(channel);
  switch (reason) {
    case "mention": return `${author} mentioned you in ${where}`;
    case "channel": return `${author} mentioned @channel in ${where}`;
    case "dm": return `${author} sent you a message`;
    case "thread": return `${author} replied in a thread in ${where}`;
    case "message": return `${author} posted in ${where}`;
  }
};

const TOPICS: Record<MessagesNotifyReason, string> = { mention: "messages.mention", channel: "messages.mention", dm: "messages.dm", thread: "messages.thread", message: "messages.message" };

/**
 * Whether a person's own settings let a reason through (D1557, T786): muted or "Nothing" stops
 * everything, `@channel` and direct mentions included; "Mentions" (channels' default) lets mentions and
 * followed threads through; "All" (DMs' default) also every new message. Someone who is not a member
 * (a public channel's reader following a thread) has the conversation's default, unmuted.
 */
export function levelAllows(pref: { level: NotifyLevel; muted: boolean }, reason: MessagesNotifyReason) {
  if (pref.muted || pref.level === "none") return false;
  if (reason === "dm" || reason === "message") return pref.level === "all";
  return true;
}

/** Each member's level and mute in a conversation. */
function preferencesOf(channel: Pick<ChannelRow, "id" | "kind">) {
  const rows = db.query("SELECT user_id, notify, muted FROM channel_members WHERE channel_id = ?").all(channel.id) as Array<{ user_id: string; notify: string; muted: number }>;
  const prefs = new Map(rows.map((row) => [row.user_id, { level: effectiveNotifyLevel(channel.kind, row.notify), muted: row.muted === 1 }]));
  return (userId: string) => prefs.get(userId) ?? { level: effectiveNotifyLevel(channel.kind, "default"), muted: false };
}

/**
 * Notifies for a posted (or edited) message; call inside its transaction. `mentions`: the mention rows
 * just added (members only). `fresh`: a new message (DMs and followed threads notify only then; an edit
 * notifies newly added mentions only). Returns who was notified.
 */
export function notifyMessage(input: { channel: ChannelRow; row: PostedRow; authorId: string | null; authorName?: string; mentions: Array<{ userId: string; kind: "user" | "channel" }>; fresh: boolean; mentionsOnly?: boolean }): string[] {
  const { channel, row } = input;
  // An incoming webhook's message (D1574) has no author account: its name is given, and it notifies mentions only.
  const authorId = input.authorId ?? "";
  const author = input.authorName ?? (db.query("SELECT display_name FROM users WHERE id = ?").get(authorId) as { display_name: string } | null)?.display_name ?? "Someone";
  const notified = new Set<string>([authorId]);
  const dedupeKey = bellKey(row);
  const href = hrefOf(channel, row);
  const prefOf = preferencesOf(channel);
  const send = (reason: MessagesNotifyReason, userIds: string[]) => {
    // Each person's level and mute here decide (D1557, T786): @channel, edits and key posts all pass through this.
    const fresh = userIds.filter((id) => !notified.has(id) && levelAllows(prefOf(id), reason));
    for (const id of fresh) notified.add(id);
    if (!fresh.length) return;
    notify({
      userIds: fresh, module: "messages", topic: TOPICS[reason], title: titleFor(reason, author, channel), href, actor: input.authorId, dedupeKey, push: true,
      email: {
        template: MESSAGES_MAIL_TEMPLATE, payload: { channelId: channel.id, messageId: row.id, actorId: input.authorId, reason },
        coalesceKey: `messages.unread:${dedupeKey.slice("messages:".length)}`, windowMs: WINDOW_MS.activity
      }
    });
  };
  send("mention", input.mentions.filter((item) => item.kind === "user").map((item) => item.userId));
  send("channel", input.mentions.filter((item) => item.kind === "channel").map((item) => item.userId));
  if (input.mentionsOnly) {
    notified.delete(authorId);
    return [...notified];
  }
  // Every new timeline message: a DM's members (default All) and channel members who chose All (D1557).
  if (input.fresh && !isThreadReply(row)) {
    const others = (db.query("SELECT user_id FROM channel_members WHERE channel_id = ? AND user_id <> ?").all(channel.id, authorId) as Array<{ user_id: string }>).map((item) => item.user_id);
    send(isDmKind(channel.kind) ? "dm" : "message", others);
  }
  if (input.fresh && row.thread_root_id) {
    const followers = (db.query("SELECT user_id FROM thread_follows WHERE root_id = ? AND following = 1 AND user_id <> ?").all(row.thread_root_id, authorId) as Array<{ user_id: string }>)
      .map((item) => item.user_id).filter((id) => !notified.has(id) && channelLevel(channel, id) !== "none");
    send("thread", followers);
  }
  notified.delete(authorId);
  return [...notified];
}

/** Marks the person's unread Messages bell rows with these keys read (reading or posting in the conversation or thread). */
export function clearBell(userId: string, keys: readonly string[]) {
  if (!keys.length) return 0;
  return changedRows(db.query("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND module = 'messages' AND dedupe_key IN (SELECT value FROM json_each(?))"), now(), userId, JSON.stringify(keys));
}

// ---------------------------------------------------------------- mail

type UnreadMail = { actor: string; reason: MessagesNotifyReason; where: string; href: string };

const VERB: Record<MessagesNotifyReason, (where: string) => string> = {
  mention: (where) => `mentioned you in ${where}`,
  channel: (where) => `mentioned @channel in ${where}`,
  dm: () => "sent you a message",
  thread: (where) => `replied in a thread in ${where}`,
  message: (where) => `posted in ${where}`
};

const unreadTemplate = defineTemplate<UnreadMail>({
  name: MESSAGES_MAIL_TEMPLATE,
  class: "activity",
  category: "messages",
  render: (data, context) => {
    const line = `${personName(data.actor)} ${VERB[data.reason](data.where)}`;
    return layout({
      instanceName: context.instanceName, subject: line, preheader: "Open Nook to read it.", eyebrow: "Messages", title: line,
      lead: `${line}.`, blocks: [paragraph("You have not read it yet. Messages are only shown in Nook.")],
      action: { label: "Open the conversation", href: data.href },
      footer: activityFooter("messages", "You got this because someone mentioned you, wrote to you, or replied in a thread you follow.", context)
    });
  },
  fixture: () => ({ actor: "Asha Rao", reason: "mention", where: "#general", href: "https://nook.example/messages/general-0abc123def/m/0190c3d2-7b1e-7000-8000-000000000001" })
});

const REASONS = new Set<MessagesNotifyReason>(["mention", "channel", "dm", "thread", "message"]);

/** Re-reads the message as the recipient at send time: gone, unreadable, or already read sends nothing (T773). */
function resolveUnread(payload: Record<string, unknown>, recipient: { id: string }) {
  const messageId = typeof payload.messageId === "string" ? payload.messageId : "";
  const row = db.query("SELECT id, seq, channel_id, thread_root_id, broadcast, deleted_at, activity_seq FROM messages WHERE id = ?").get(messageId) as (PostedRow & { deleted_at: string | null; activity_seq: number | null }) | null;
  if (!row || row.deleted_at !== null) return { skip: "empty" as const };
  const channel = db.query("SELECT * FROM channels WHERE id = ?").get(row.channel_id) as ChannelRow | null;
  if (!channel || channelLevel(channel, recipient.id) === "none") return { skip: "access_lost" as const };
  const member = db.query("SELECT last_read_seq, notify, muted FROM channel_members WHERE channel_id = ? AND user_id = ?").get(channel.id, recipient.id) as { last_read_seq: number; notify: string; muted: number } | null;
  const queuedReason = REASONS.has(payload.reason as MessagesNotifyReason) ? payload.reason as MessagesNotifyReason : "mention";
  // Muted, or the level lowered, since it was queued (D1557): nothing is sent.
  if (member && !levelAllows({ level: effectiveNotifyLevel(channel.kind, member.notify), muted: member.muted === 1 }, queuedReason)) return { skip: "empty" as const };
  const follow = row.thread_root_id ? db.query("SELECT last_read_seq FROM thread_follows WHERE root_id = ? AND user_id = ?").get(row.thread_root_id, recipient.id) as { last_read_seq: number } | null : null;
  const readUpTo = isThreadReply(row) ? Math.max(follow?.last_read_seq ?? 0, 0) : member?.last_read_seq ?? 0;
  // A late agent answer is news from its activity mark, not its place (D1595).
  if (readUpTo >= (isThreadReply(row) ? row.activity_seq ?? row.seq : row.seq)) return { skip: "empty" as const };
  // A webhook's message (D1574) names its webhook.
  // MSG-E: an agent's answer names its agent.
  const named = db.query("SELECT webhook_name, agent_name FROM messages WHERE id = ?").get(row.id) as { webhook_name: string | null; agent_name: string | null } | null;
  const hook = named?.webhook_name ?? named?.agent_name ?? null;
  const actor = typeof payload.actorId === "string" ? (db.query("SELECT display_name FROM users WHERE id = ?").get(payload.actorId) as { display_name: string } | null)?.display_name ?? "Someone" : hook ?? "Someone";
  const reason = REASONS.has(payload.reason as MessagesNotifyReason) ? payload.reason as MessagesNotifyReason : "mention";
  return { data: { actor, reason, where: conversationWords(channel), href: appLink(hrefOf(channel, row)) } satisfies UnreadMail };
}

export const messagesMailTemplates: Record<string, RegisteredMailTemplate<never>> = {
  [MESSAGES_MAIL_TEMPLATE]: { ...unreadTemplate, resolve: resolveUnread } as unknown as RegisteredMailTemplate<never>
};
