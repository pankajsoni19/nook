import { audit, changedRows, db, now } from "../db";
import { purgeAfterFrom } from "../bin";
import { canWriteContent } from "../team/userRole";
import {
  MESSAGE_LIMITS, NOTIFY_LEVELS, effectiveNotifyLevel, isDmKind,
  type ChannelView, type ConvertResult, type ForwardResult, type MembershipPatch, type MembershipState, type MessageView, type PinsPage
} from "../../shared/messages";
import { account, channelLevel, channelRow, levelAtLeast, memberRow, type ChannelRow } from "./access";
import { mayAttach, ownedFilesOf, type PreparedFile } from "./files";
import { webhookAuthors } from "./webhookState";
import { agentAuthors, isAgentReply } from "./agentState";
import type { MessageBlock } from "../../shared/messageBlocks";
import {
  checkName, FORWARD_SNAPSHOT_MAX_BYTES, invalid, isUniqueViolation, messageView, messageViews, MessagesError, nameTaken, notFound, parseForward, postMessage, readChannel, readOnly, refuseArchived,
  requireChannel, requireMessage, systemMessage, usersById, write, type Actor, type MessageRow, type StoredForward
} from "./service";

/**
 * Messages, wave MSG-C (docs/plan/MESSAGES.md §8.3–8.5, D1554–D1559): pins, forwards, archive, the
 * Bin, conversions, and each member's own level, mute and star. Every write runs through the service's
 * `write` (one transaction with its events) and the one access predicate (access.ts).
 */

// ---------------------------------------------------------------- pins (D1555)

/**
 * `PUT|DELETE /messages/:id/pin`: anyone who can post pins or unpins a message of the conversation
 * (not a system line, not a deleted one), up to 100 per conversation, never in an archived one. A pin
 * adds a system line (no notification); unpinning adds none. Other members' rows update through
 * `message.updated` (the released event CHECK has no pin event).
 */
export function setPin(messageId: string, userId: string, on: boolean, options: { previews?: boolean } = {}): { message: MessageView } {
  const { message, channel, level } = requireMessage(messageId, userId);
  if (!levelAtLeast(level, "post")) throw new MessagesError(403, "NOT_A_MEMBER", "Join the channel first");
  refuseArchived(channel);
  if (message.author_kind === "system" || message.deleted_at !== null) throw invalid("System lines and deleted messages cannot be pinned", "PIN_NOT_ALLOWED");
  // MSG-E fixes (B1): an agent's answer is pinned once it is there (never "Thinking…" or a failure); unpinning always works.
  if (on && isAgentReply(message) && message.agent_state !== "done") throw invalid("This answer is not finished", "PIN_NOT_ALLOWED");
  write((events) => {
    if (on) {
      if (db.query("SELECT 1 FROM message_pins WHERE channel_id = ? AND message_id = ?").get(channel.id, message.id)) return;
      const count = (db.query("SELECT COUNT(*) AS n FROM message_pins WHERE channel_id = ?").get(channel.id) as { n: number }).n;
      if (count >= MESSAGE_LIMITS.pinsPerChannel) throw new MessagesError(409, "PIN_LIMIT", `A conversation can have up to ${MESSAGE_LIMITS.pinsPerChannel} pins; unpin one first`, { limit: MESSAGE_LIMITS.pinsPerChannel });
      db.query("INSERT INTO message_pins (channel_id, message_id, pinned_by, created_at) VALUES (?, ?, ?, ?)").run(channel.id, message.id, userId, now());
      systemMessage(channel.id, { type: "pinned", actorId: userId, messageId: message.id }, events, userId);
      audit(userId, null, "messages.message_pinned", { channelId: channel.id, messageId: message.id });
    } else {
      if (!changedRows(db.query("DELETE FROM message_pins WHERE channel_id = ? AND message_id = ?"), channel.id, message.id)) return;
      audit(userId, null, "messages.message_unpinned", { channelId: channel.id, messageId: message.id });
    }
    events.push({ channelId: channel.id, type: "message.updated", messageId: message.id, actorId: userId });
  });
  return { message: messageView(db.query("SELECT * FROM messages WHERE id = ?").get(message.id) as MessageRow, userId, options) };
}

/** `GET /channels/:ref/pins`: the conversation's pinned messages, newest pin first (readers only). */
export function listPins(ref: string, userId: string, options: { previews?: boolean } = {}): PinsPage {
  const { channel } = requireChannel(ref, userId);
  const rows = db.query(`SELECT m.*, p.pinned_by AS pin_by, p.created_at AS pin_at FROM message_pins p JOIN messages m ON m.id = p.message_id
    WHERE p.channel_id = ? AND m.deleted_at IS NULL ORDER BY p.created_at DESC, m.seq DESC LIMIT ${MESSAGE_LIMITS.pinsPerChannel}`).all(channel.id) as Array<MessageRow & { pin_by: string | null; pin_at: string }>;
  const views = messageViews(rows, channel, userId, options);
  const users = usersById(rows.flatMap((row) => row.pin_by ? [row.pin_by] : []));
  return { pins: rows.map((row, index) => ({ message: views[index]!, pinnedBy: row.pin_by ? users.get(row.pin_by) ?? null : null, pinnedAt: row.pin_at })) };
}

// ---------------------------------------------------------------- forward (D1554)

const sourceKind = (channel: ChannelRow) => channel.kind;

/**
 * `POST /messages/:id/forward {targets, comment?}`: one new message per target (1–5), authored by the
 * forwarder, carrying a snapshot of the source. The forwarder must read the source and post in every
 * target; any refused target refuses the whole request (`FORWARD_REFUSED` with a code per target) and
 * nothing is posted. System lines and deleted messages are refused; forwarding a forward forwards its
 * original snapshot. Files travel only when the forwarder uploaded them (new links on each new
 * message); the rest are named as not shared. A Files item of theirs (not an Attachments-folder
 * upload) travels only with `confirmFiles: true` (D396; else 409 CONFIRM_REQUIRED naming each file, and
 * nothing is posted). Mentions in the snapshot notify nobody (only the comment's mentions are read).
 * The snapshot never changes afterwards (T780); one that would pass the column's 256 KiB is refused
 * with 400 FORWARD_TOO_LARGE before anything is written.
 */
export function forwardMessage(actor: Actor, messageId: string, input: { targets: readonly string[]; comment?: string; confirmFiles?: boolean }): ForwardResult {
  const { message, channel } = requireMessage(messageId, actor.userId);
  if (message.author_kind === "system" || message.deleted_at !== null) throw invalid("System lines and deleted messages cannot be forwarded", "FORWARD_NOT_ALLOWED");
  // MSG-E (D1586): an agent's answer travels once it is there (never "Thinking…", a failure, or a cancel).
  if (isAgentReply(message) && message.agent_state !== "done") throw invalid("This answer is not finished", "FORWARD_NOT_ALLOWED");
  const refs = [...new Set(input.targets.map((ref) => ref.trim().toLowerCase()))];
  if (!refs.length || refs.length > MESSAGE_LIMITS.forwardTargets) throw invalid(`Forward to 1 to ${MESSAGE_LIMITS.forwardTargets} conversations`, "INVALID");
  const comment = (input.comment ?? "").trimEnd();
  if (comment.length > MESSAGE_LIMITS.forwardComment) throw invalid(`A comment is at most ${MESSAGE_LIMITS.forwardComment} characters`, "TOO_LONG");
  // Every target first: unreadable ones look missing (NOT_FOUND), readable ones say why they refuse.
  const targets: ChannelRow[] = [];
  const refused: Array<{ target: string; code: string }> = [];
  for (const ref of refs) {
    const target = channelRow(ref);
    const level = channelLevel(target, actor.userId);
    if (!target || level === "none") refused.push({ target: ref, code: "NOT_FOUND" });
    else if (!levelAtLeast(level, "post")) refused.push({ target: ref, code: "NOT_A_MEMBER" });
    else if (target.archived_at !== null) refused.push({ target: ref, code: "CHANNEL_ARCHIVED" });
    else targets.push(target);
  }
  if (refused.length) throw new MessagesError(400, "FORWARD_REFUSED", "This message cannot be forwarded to every conversation you chose", { targets: refused });
  const snapshot = snapshotOf(message, channel, actor.userId);
  // Within the column's cap, checked here so nothing is posted when it cannot be stored (review C finding 2).
  if (Buffer.byteLength(JSON.stringify(snapshot.stored), "utf8") > FORWARD_SNAPSHOT_MAX_BYTES) {
    throw invalid("This message is too large to forward; copy the part you need instead", "FORWARD_TOO_LARGE");
  }
  const carried: PreparedFile[] = snapshot.carried;
  // The D396 rule (review C finding 3): the forwarder's Files items (not Attachments-folder uploads) open to a new audience only when confirmed.
  const unconfirmed = carried.filter((file) => file.fromFiles);
  if (unconfirmed.length && input.confirmFiles !== true) {
    const names = new Map(snapshot.names);
    throw new MessagesError(409, "CONFIRM_REQUIRED", "People who can read the conversations you chose will be able to open these files", {
      files: unconfirmed.map((file) => ({ id: file.documentId, name: names.get(file.documentId) ?? "" }))
    });
  }
  const views = db.transaction(() => targets.map((target) => postMessage(actor, target.id, { markdown: comment, forward: snapshot.stored, files: carried }).message))();
  return { messages: views };
}

/** The snapshot a forward stores, and the forwarder's own files that travel with it (with their names, for a confirm). */
function snapshotOf(message: MessageRow, channel: ChannelRow, forwarderId: string): { stored: StoredForward; carried: PreparedFile[]; names: Array<[string, string]> } {
  const earlier = parseForward(message.forward_json);
  const canAttach = mayAttach(forwarderId);
  const files = ownedFilesOf(message.id, forwarderId);
  const carried: PreparedFile[] = canAttach ? files.filter((file) => file.owned).map((file) => ({ documentId: file.documentId, width: file.width, height: file.height, fromFiles: file.fromFiles })) : [];
  const names = files.map((file): [string, string] => [file.documentId, file.name]);
  const notShared = files.filter((file) => !carried.some((item) => item.documentId === file.documentId)).map((file) => ({ name: file.name, notShared: true as const }));
  // A forward of a forward is the original snapshot (flattened), with this message's own files sorted the same way.
  // Its plain text is derived when read (an older snapshot's stored `text` is dropped here).
  if (earlier) {
    const { text: _derived, ...rest } = earlier;
    return { stored: { ...rest, files: [...earlier.files, ...notShared] }, carried, names };
  }
  const author = message.author_user_id ? usersById([message.author_user_id]).get(message.author_user_id) ?? null : webhookAuthors([message]).get(message.id) ?? agentAuthors([message]).get(message.id) ?? null;
  const kind = sourceKind(channel);
  // Review C A2 (D1548): the people the source's mention rows recorded, by their names now; any other token stays text.
  const recorded = (db.query("SELECT user_id FROM message_mentions WHERE message_id = ? AND kind = 'user'").all(message.id) as Array<{ user_id: string }>).map((row) => row.user_id);
  const named = usersById(recorded);
  const mentions = Object.fromEntries(recorded.flatMap((id) => { const user = named.get(id); return user ? [[id, user.name]] : []; }));
  return {
    names,
    stored: {
      v: 1, sourceMessageId: message.id, sourceChannelId: channel.id,
      // A webhook's message travels as a BOT (D1574).
      // MSG-E (D1586): an agent's answer travels as the agent, with who ran it (the name then).
      author: author?.kind === "agent" ? { name: author.name, kind: "agent", ...(author.runBy ? { runBy: author.runBy.name } : {}) }
        : { name: author?.name ?? "Someone", kind: author?.kind === "webhook" ? "integration" : author?.kind ?? "person" }, createdAt: message.created_at,
      // No `text`: it is derived from the Markdown and blocks when read (forwardText; review C finding 2).
      // A card's buttons answer only on the card itself (D1570): a forward keeps its links, not its buttons.
      markdown: message.body_md, blocks: message.blocks_json ? withoutButtons(JSON.parse(message.blocks_json) as MessageBlock[]) : null,
      // The name travels only for a public channel (D1554): never a private channel's or a DM's people.
      source: { kind, ...(kind === "public" && channel.name ? { name: channel.name } : {}) },
      files: notShared,
      mentions
    },
    carried
  };
}

/** A card without its `button` elements (links stay); an `actions` block left empty goes. */
function withoutButtons(blocks: readonly MessageBlock[]): MessageBlock[] | null {
  const kept = blocks.flatMap((block): MessageBlock[] => {
    if (block.type !== "actions") return [block];
    const elements = block.elements.filter((element) => element.type !== "button");
    return elements.length ? [{ ...block, elements }] : [];
  });
  return kept.length ? kept : null;
}

// ---------------------------------------------------------------- archive, Bin, convert (D1556, D1559)

function refuseDmChange(channel: ChannelRow | null, userId: string, code: "DM_CANNOT_ARCHIVE" | "DM_CANNOT_DELETE" | "DM_CANNOT_CONVERT") {
  if (!channel || channelLevel(channel, userId) === "none") throw notFound();
  if (code !== "DM_CANNOT_CONVERT" ? isDmKind(channel.kind) : channel.kind === "dm") {
    throw new MessagesError(403, code, code === "DM_CANNOT_ARCHIVE" ? "Direct messages cannot be archived" : code === "DM_CANNOT_DELETE" ? "Direct messages cannot be deleted" : "A direct message between two people cannot become a channel");
  }
}

/** `POST /channels/:ref/archive|unarchive`: managers and owners who can write content; never DMs. */
export function setArchived(ref: string, userId: string, archived: boolean): ChannelView {
  refuseDmChange(channelRow(ref), userId, "DM_CANNOT_ARCHIVE");
  const { channel } = requireChannel(ref, userId, "manage");
  if (!canWriteContent(userId)) throw readOnly();
  if ((channel.archived_at !== null) !== archived) {
    write((events) => {
      const at = now();
      if (!archived) db.query("UPDATE channels SET archived_at = NULL, revision = revision + 1, updated_at = ? WHERE id = ?").run(at, channel.id);
      systemMessage(channel.id, { type: archived ? "archived" : "unarchived", actorId: userId }, events, userId);
      if (archived) db.query("UPDATE channels SET archived_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(at, at, channel.id);
      events.push({ channelId: channel.id, type: "channel.updated", actorId: userId });
      audit(userId, null, archived ? "messages.channel_archived" : "messages.channel_unarchived", { channelId: channel.id });
    });
  }
  return readChannel(channel.id, userId);
}

/**
 * `DELETE /channels/:ref`: owners who can write content move a channel to the Bin (30 days); never
 * DMs. While binned it is NOT_FOUND for everyone (owners too, except their Bin), its files are not
 * readable through it, and its name is free. Each member's stream is told it is gone.
 */
export function binChannel(ref: string, userId: string): { deleted: true; purgeAfter: string } {
  refuseDmChange(channelRow(ref), userId, "DM_CANNOT_DELETE");
  const { channel } = requireChannel(ref, userId, "owner");
  if (!canWriteContent(userId)) throw readOnly();
  const deletedAt = new Date();
  const purgeAfter = purgeAfterFrom(deletedAt);
  write((events) => {
    db.query("UPDATE channels SET deleted_at = ?, deleted_by = ?, purge_after = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL").run(deletedAt.toISOString(), userId, purgeAfter, deletedAt.toISOString(), channel.id);
    for (const member of membersOf(channel.id)) events.push({ channelId: channel.id, type: "member.changed", actorId: userId, targetUserId: member });
    // Its unread bell rows lead nowhere now: read them.
    db.query(`UPDATE notifications SET read_at = ? WHERE module = 'messages' AND read_at IS NULL AND (dedupe_key = ? OR dedupe_key IN (
      SELECT 'messages:t:' || m.id FROM messages m WHERE m.channel_id = ? AND m.reply_count > 0))`).run(deletedAt.toISOString(), `messages:c:${channel.id}`, channel.id);
    audit(userId, null, "messages.channel_deleted", { channelId: channel.id });
  });
  return { deleted: true, purgeAfter };
}

export const membersOf = (channelId: string) => (db.query("SELECT user_id FROM channel_members WHERE channel_id = ?").all(channelId) as Array<{ user_id: string }>).map((row) => row.user_id);

/**
 * `POST /channels/:ref/convert`. A group DM becomes a private channel in place (D1559): any member who
 * can write content, with a valid free name; the converter becomes its owner, the others members;
 * nobody's list hides it any more; it cannot go back. A channel switches between public and private by
 * its owners; private → public needs `confirmName` equal to its name (its whole history opens to the
 * team). A 1:1 DM never converts. Audited with ids and kinds only; a system line records it.
 */
export function convertChannel(ref: string, userId: string, input: { to: "public" | "private"; name?: string; confirmName?: string }): ConvertResult {
  refuseDmChange(channelRow(ref), userId, "DM_CANNOT_CONVERT");
  const { channel, level } = requireChannel(ref, userId, "post");
  if (!canWriteContent(userId)) throw readOnly();
  refuseArchived(channel);
  const from = channel.kind;
  if (from === "group_dm") {
    if (input.to !== "private") throw invalid("A group conversation becomes a private channel", "INVALID_CONVERSION");
    const name = input.name ?? "";
    checkName(name);
    try {
      write((events) => {
        if (nameTaken(name)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
        db.query("UPDATE channels SET kind = 'private', name = ?, dm_key = NULL, revision = revision + 1, updated_at = ? WHERE id = ? AND kind = 'group_dm'").run(name, now(), channel.id);
        db.query("UPDATE channel_members SET role = CASE WHEN user_id = ? THEN 'owner' ELSE 'member' END, hidden = 0 WHERE channel_id = ?").run(userId, channel.id);
        systemMessage(channel.id, { type: "converted", actorId: userId, from, to: "private" }, events, userId);
        events.push({ channelId: channel.id, type: "channel.updated", actorId: userId });
        for (const member of membersOf(channel.id)) events.push({ channelId: channel.id, type: "member.changed", actorId: userId, targetUserId: member });
        audit(userId, null, "messages.channel_converted", { channelId: channel.id, from, to: "private" });
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new MessagesError(409, "NAME_TAKEN", "A channel with this name already exists");
      throw error;
    }
    return { channel: readChannel(channel.id, userId), keyReachWidened: true };
  }
  if (level !== "owner") throw new MessagesError(403, "NOT_OWNER", "Only the channel's owners can do this");
  if (input.to === from) throw invalid(`This channel is already ${from}`, "INVALID_CONVERSION");
  if (input.confirmName !== undefined || input.to === "public") {
    if (input.confirmName !== channel.name) throw invalid("Type the channel's name to confirm", "CONFIRM_NAME_MISMATCH");
  }
  write((events) => {
    db.query("UPDATE channels SET kind = ?, revision = revision + 1, updated_at = ? WHERE id = ?").run(input.to, now(), channel.id);
    systemMessage(channel.id, { type: "converted", actorId: userId, from, to: input.to }, events, userId);
    events.push({ channelId: channel.id, type: "channel.updated", actorId: userId });
    audit(userId, null, "messages.channel_converted", { channelId: channel.id, from, to: input.to });
  });
  return { channel: readChannel(channel.id, userId), keyReachWidened: false };
}

// ---------------------------------------------------------------- your own settings (D1557, D1558, T781)

const membershipState = (channel: ChannelRow, userId: string): MembershipState => {
  const member = memberRow(channel.id, userId)!;
  return { notify: effectiveNotifyLevel(channel.kind, member.notify), notifyIsDefault: member.notify === "default", muted: member.muted === 1, starred: member.starred === 1 };
};

/**
 * `PATCH /channels/:ref/membership {notify?, muted?, starred?}`: the caller's own level, mute and star
 * in a conversation they are a member of (viewers and guests too); allowed while archived. Only their
 * own devices hear of it (`read.updated`, T768, T781).
 */
export function updateMembership(ref: string, userId: string, patch: MembershipPatch): MembershipState {
  const { channel } = requireChannel(ref, userId, "post");
  if (patch.notify !== undefined && patch.notify !== "default" && !(NOTIFY_LEVELS as readonly string[]).includes(patch.notify)) throw invalid("Choose all, mentions, none or default", "INVALID");
  write((events) => {
    const sets: string[] = [];
    const values: Array<string | number> = [];
    if (patch.notify !== undefined) { sets.push("notify = ?"); values.push(patch.notify); }
    if (patch.muted !== undefined) { sets.push("muted = ?"); values.push(patch.muted ? 1 : 0); }
    if (patch.starred !== undefined) { sets.push("starred = ?"); values.push(patch.starred ? 1 : 0); }
    if (!sets.length) return;
    if (changedRows(db.query(`UPDATE channel_members SET ${sets.join(", ")} WHERE channel_id = ? AND user_id = ?`), ...values, channel.id, userId)) {
      events.push({ channelId: channel.id, type: "read.updated", actorId: userId, targetUserId: userId });
    }
  });
  return membershipState(channel, userId);
}

/** The person's account is live (for the Bin provider's owner checks). */
export const liveAccount = (userId: string) => { const user = account(userId); return user !== null && user.disabled_at === null; };
