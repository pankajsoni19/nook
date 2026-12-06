import type { ActionElement } from "../../shared/messageBlocks";

/**
 * Card buttons (docs/plan/MESSAGES.md §9.1, D1570): which surfaces draw them, why they are off, and
 * what a card's version is. Pure, and small: the main Messages chunk uses it (the click state is in
 * cardClicksModel.ts, loaded with CardActions.tsx).
 *
 * - A click shows "Sending…" at once (so the line under the buttons appears with the click itself, not
 *   later), then "Sent to {name}…" with the whole group disabled, until the bot changes the card (a
 *   `message.updated` frame: the message's `updatedAt` or its blocks change) or 10 s pass; then the
 *   buttons work again with "No answer yet. Try again?".
 * - Where a card is a copy or a preview (a forward card, a search hit, the forward dialog) buttons are not
 *   drawn at all; link buttons are (they only open an address).
 */

/** Where a card is drawn: the timeline, a thread and the Pins pane use buttons; copies and previews never do. */
export type CardSurface = "live" | "copy";

/** Why the buttons cannot be used here (shown on hover and focus), or null when they can. */
export function cardBlockedReason(state: { archived: boolean; member: boolean; canPost: boolean }): string | null {
  if (state.archived) return "This conversation is archived, so its buttons no longer work.";
  if (!state.member) return "Join the channel to use its buttons.";
  if (!state.canPost) return "You can read this conversation but not use its buttons.";
  return null;
}

/**
 * A card in the Threads, Mentions or Search view (review MSG-D B6): its conversation's brief does not
 * carry `you`, so where the channel is known not to take clicks here (not in your list: archived, left
 * or never joined) the buttons are off with a reason; a DM, or a channel in your list, works. Unknown
 * (no brief): the server decides.
 */
export function viewCardBlocked(channel: { id: string; kind: string } | null, listed: readonly { id: string }[]): string | null {
  if (!channel || channel.kind === "dm" || channel.kind === "group_dm") return null;
  return listed.some((item) => item.id === channel.id) ? null : "Open the conversation to use its buttons: it is archived or you are not in it.";
}

/** A link button's address when it may open (https only, no credentials), else null (drawn as plain text). */
export function linkTarget(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.hostname ? parsed.href : null;
  } catch {
    return null;
  }
}

/** The elements a surface draws: a copy keeps links only. */
export const shownElements = (elements: readonly ActionElement[], surface: CardSurface): ActionElement[] =>
  surface === "live" ? [...elements] : elements.filter((element) => element.type === "link");

/** What identifies the card's current version: the bot changing it ends a wait. */
export const cardVersion = (message: { updatedAt?: string | null; blocks?: unknown }) => `${message.updatedAt ?? ""}|${JSON.stringify(message.blocks ?? null)}`;
