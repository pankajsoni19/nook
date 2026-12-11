import { agentMentionMarkdown, blankCode, channelMentionMarkdown, extractMentions, MESSAGE_LIMITS } from "../../shared/messages";
import { mentionMarkdown } from "../../shared/itemActivity";
import { channelMentionAsks, channelMentionNote, liveTokens, storedMentions, type ChannelMentionRule, type MentionToken } from "../ui/mentions/mentionTokensModel";

/**
 * The composer's keys and drafts (docs/plan/MESSAGES.md §5.6 "Composer"). Pure.
 *
 * Enter sends, Shift+Enter is a new line, and nothing happens during IME composition (a Japanese or
 * Chinese input method confirms its candidate with Enter). On a touch device Enter is a new line and
 * the Send button sends (Slack mobile). Up in an empty composer edits your last message. Escape closes
 * the topmost layer. Alt+↑/↓ moves to the previous or next channel, Alt+Shift+↑/↓ to the next unread.
 */

export type KeyInput = { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean; keyCode?: number };

export type ComposerAction = "send" | "edit-last" | "escape" | "channel-prev" | "channel-next" | "unread-prev" | "unread-next";

/** Alt+↑/↓ and Alt+Shift+↑/↓ anywhere in Messages (not only in the composer). */
export function navigationKeyAction(input: KeyInput): ComposerAction | null {
  if (!input.altKey || input.ctrlKey || input.metaKey) return null;
  if (input.key === "ArrowUp") return input.shiftKey ? "unread-prev" : "channel-prev";
  if (input.key === "ArrowDown") return input.shiftKey ? "unread-next" : "channel-next";
  return null;
}

type KeyTarget = { tagName?: string; isContentEditable?: boolean; closest?: (selector: string) => unknown } | null;

/**
 * Whether Alt+↑/↓ pressed on `target` may switch channel (MSG-A review A6): not from the inline edit
 * (switching would lose the edit) nor from any other field (a search box, a dialog's input), where the
 * arrows move the caret. The composer handles the keys itself.
 */
export function channelKeysAllowed(target: KeyTarget): boolean {
  if (!target) return true;
  if (target.closest?.(".msg-edit")) return false;
  const tag = (target.tagName ?? "").toUpperCase();
  return !(tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable);
}

/** What a key in the composer does; null leaves it to the textarea (typing, a new line). */
export function composerKeyAction(input: KeyInput, context: { touch: boolean; empty: boolean }): ComposerAction | null {
  // IME composition (keyCode 229 covers browsers that end composition before keydown).
  if (input.isComposing || input.keyCode === 229) return null;
  const navigation = navigationKeyAction(input);
  if (navigation) return navigation;
  if (input.key === "Enter") {
    if (input.altKey) return null;
    if (input.ctrlKey || input.metaKey) return "send";
    if (input.shiftKey || context.touch) return null;
    return "send";
  }
  if (input.key === "ArrowUp" && context.empty && !input.shiftKey && !input.ctrlKey && !input.metaKey) return "edit-last";
  if (input.key === "Escape") return "escape";
  return null;
}

/** What a key in an inline edit does: Enter saves (not on touch, not while composing), Escape cancels. */
export function editKeyAction(input: KeyInput, context: { touch: boolean }): "save" | "cancel" | null {
  if (input.isComposing || input.keyCode === 229) return null;
  if (input.key === "Escape") return "cancel";
  if (input.key === "Enter" && !input.shiftKey && !input.altKey && (input.ctrlKey || input.metaKey || !context.touch)) return "save";
  return null;
}

/** The text a send would post: trailing whitespace dropped (the server does the same), or null when empty or too long. */
export function sendableText(value: string): string | null {
  const text = value.replace(/\s+$/u, "");
  if (!text.trim() || text.length > MESSAGE_LIMITS.body) return null;
  return text;
}

/** The hint line under the composer (fixed height; the same words on every channel). */
export function composerHint(options: { touch: boolean; length: number }): string {
  if (options.length > MESSAGE_LIMITS.body) return `${(options.length - MESSAGE_LIMITS.body).toLocaleString()} characters over the limit`;
  if (options.touch) return "Markdown works: **bold**, _italic_, `code`";
  return "Enter to send · Shift+Enter for a new line · Markdown works";
}

// ---------------------------------------------------------------- drafts (this device, D1517)

/**
 * Everything Messages keeps on this device is under `nook.messages.<userId>.` (MSG-A review A1): an
 * unsent draft or the last channel never reaches the next person who signs in on the same browser.
 */
export const STORAGE_PREFIX = "nook.messages.";
export const userPrefix = (userId: string) => `${STORAGE_PREFIX}${userId}.`;

export type DraftScope = { userId: string; channelId: string; threadRootId?: string | null };

export const draftKey = (scope: DraftScope) => `${userPrefix(scope.userId)}draft.${scope.channelId}${scope.threadRootId ? `.t.${scope.threadRootId}` : ""}`;

/** The channel a computer reopens at /messages, per person. */
export const lastChannelKey = (userId: string) => `${userPrefix(userId)}last`;

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type ListableStorage = DraftStorage & Pick<Storage, "key" | "length">;

/**
 * When Messages starts for a person: removes every Messages key that is not theirs (another person's
 * drafts, and the un-keyed `nook.messages.draft.*` / `nook.messages.last` of earlier builds). Returns
 * how many went.
 */
export function purgeOtherUsersStorage(userId: string, store: ListableStorage | null = storage() as ListableStorage | null): number {
  if (!store) return 0;
  try {
    const own = userPrefix(userId);
    const doomed: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key && key.startsWith(STORAGE_PREFIX) && !key.startsWith(own)) doomed.push(key);
    }
    for (const key of doomed) store.removeItem(key);
    return doomed.length;
  } catch { return 0; }
}

const storage = (): DraftStorage | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
};

export function readDraft(scope: DraftScope, store: DraftStorage | null = storage()): string {
  try { return store?.getItem(draftKey(scope)) ?? ""; } catch { return ""; }
}

/** Saves a draft; an empty one is removed. Storage that refuses (full, private mode) is ignored. */
export function writeDraft(scope: DraftScope, text: string, store: DraftStorage | null = storage()) {
  try {
    if (!text.trim()) store?.removeItem(draftKey(scope));
    else store?.setItem(draftKey(scope), text.slice(0, MESSAGE_LIMITS.body + 1000));
  } catch { /* storage refused */ }
}

type Rect = { top: number; left: number; width: number; height: number; right?: number };

/**
 * Where the composer's emoji picker is anchored (QA 1585: anchored on the button, the popover covered
 * the composer's first lines and Send). The anchor is the whole composer box's height, so the shared
 * placement puts the popover above (or below) the box, never over it, and its left edge is set so the
 * popover's right edge meets the box's right edge (the button's own left when the width is not known
 * yet). Its width is the button's, so the popover keeps its own width.
 */
export function pickerAnchorBox(box: Rect | null, button: Rect | null, popupWidth: number): { top: number; left: number; width: number; height: number } {
  if (!box) return button ? { top: button.top, left: button.left, width: button.width, height: button.height } : { top: 0, left: 0, width: 0, height: 0 };
  const right = box.right ?? box.left + box.width;
  const width = button?.width ?? 0;
  const left = popupWidth > 0 ? Math.max(box.left, right - popupWidth) : button?.left ?? box.left;
  return { top: box.top, left, width, height: box.height };
}

/** Whether the page is used by touch (Enter is a new line there). */
export const isTouchDevice = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/**
 * MSG-F review (M1, H2; D1604): in Messages' boxes a mention stands while its "@Name" is still exactly
 * where it was picked (outside code), whatever is typed next to it, as in Slack: "@Priya Patelx" is the
 * mention and an "x"; "Hi@Priya Patel" (the space before it deleted) is still the mention. Only an edit
 * into the name breaks it (the card boxes keep their stricter rule, mentionTokensModel's `liveTokens`).
 */
export function standingTokens(text: string, tokens: readonly MentionToken[]): Map<number, MentionToken> {
  const standing = new Map<number, MentionToken>();
  if (!tokens.length) return standing;
  const blanked = blankCode(text);
  for (const token of tokens) if (token.text.startsWith("@") && text.startsWith(token.text, token.at) && blanked.startsWith(token.text, token.at)) standing.set(token.at, token);
  return standing;
}

/** The box's text as sent (D1545), a mention glued to a word included: `@[Priya Patel](user:<id>)x` (the server and the chips read it so). */
export function storedStanding(text: string, tokens: readonly MentionToken[], options: Parameters<typeof storedMentions>[2]): string {
  const live = liveTokens(text, tokens);
  const rest: MentionToken[] = [];
  let out = "";
  let last = 0;
  for (const token of [...standingTokens(text, tokens).values()].sort((left, right) => left.at - right.at)) {
    if (token.at < last) continue;
    if (live.get(token.at) === token) { rest.push({ ...token, at: out.length + token.at - last }); continue; }
    const name = token.text.slice(1);
    out += text.slice(last, token.at) + (token.kind === "channel" ? channelMentionMarkdown(token.id) : token.kind === "agent" ? agentMentionMarkdown(name, token.id) : mentionMarkdown(name, token.id));
    last = token.at + token.text.length;
  }
  return storedMentions(out + text.slice(last), rest, options);
}

/**
 * MSG-I (T811): the stored syntax `@[channel](channel:<id>)` pasted or typed into a box, where the server
 * would record it as this conversation's `@channel` (the same reading as `extractMentions`: outside code,
 * this conversation's id). A link to another conversation's id is plain text on the server too.
 */
export function holdsStoredChannelMention(text: string, channelId: string): boolean {
  return mayHoldStoredChannelMention(text) && extractMentions(text).channelIds.includes(channelId.toLowerCase());
}

/**
 * MSG-J review (D1621): the cheap pre-check before the full reading; case-insensitive, as the server's
 * `CHANNEL_MENTION_PATTERN` is (`@[channel](Channel:<ID>)` is the same mention there).
 */
export const mayHoldStoredChannelMention = (text: string) => /\(channel:/i.test(text);

/** Any rule that asks: `channelMentionAsks` with it reads only whether the text holds a typed `@channel`. */
const ANY_REACH: ChannelMentionRule = { allowed: true, blocked: null, reach: MESSAGE_LIMITS.channelMentionOpenMax };

/**
 * MSG-J review (D1621): whether a text mentions `@channel` for this conversation in any form (typed or
 * stored), with no rule known: used when the conversation's view cannot load, where a failure is never a yes.
 */
export const holdsAnyChannelMention = (text: string, channelId: string) =>
  channelMentionAsks(text, ANY_REACH) || holdsStoredChannelMention(text, channelId);

/**
 * MSG-F (D1597): the question before an `@channel` reaches a large conversation. MSG-J review (D1621):
 * with no count (`reach` null) when the conversation's view could not load.
 */
export const channelMentionQuestion = (where: string, reach: number | null) => ({
  title: reach === null ? `Notify everyone in ${where}?` : `Notify all ${reach} people in ${where}?`,
  message: `@channel sends everyone in ${where} a notification about this message.`
});

/**
 * MSG-I (T811, D1597): whether sending (or saving an edit) asks first: a typed or picked `@channel`, as
 * before, or the stored syntax for this conversation. An edit asks only when it adds one (`before`).
 */
export function asksChannelMention(text: string, rule: ChannelMentionRule, channelId: string, before: string | null = null): boolean {
  if (channelMentionAsks(text, rule, before)) return true;
  if (!channelMentionAsks("@channel", rule) || !holdsStoredChannelMention(text, channelId)) return false;
  return before === null || !(channelMentionAsks(before, rule) || holdsStoredChannelMention(before, channelId));
}

/**
 * MSG-J (D1620): whether a forward's note asks before it is posted in `targetId`. The note is a plain
 * text box (no picker turns a typed `@channel` into a mention), so the server counts only the stored
 * syntax with that target's own id; a plain "@channel" is text there and never asks.
 */
export const forwardNoteAsks = (comment: string, rule: ChannelMentionRule, targetId: string) =>
  channelMentionAsks("@channel", rule) && holdsStoredChannelMention(comment, targetId);

/** MSG-I: the line under the box says the same for the stored syntax as for a typed `@channel`. */
export const channelNoteFor = (text: string, rule: ChannelMentionRule, channelId: string) =>
  channelMentionNote(text, rule) ?? (holdsStoredChannelMention(text, channelId) ? channelMentionNote("@channel", rule) : null);
