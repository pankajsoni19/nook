/**
 * Card button clicks (docs/plan/MESSAGES.md §9.1, D1570): the per-message click state and what its
 * line says. Pure; loaded with CardActions.tsx (never with the main Messages chunk).
 *
 * A click shows "Sending…" at once (so the line under the buttons appears with the click itself), then
 * "Sent to {name}…" with the whole group disabled, until the bot changes the card (a `message.updated`
 * frame: the message's `updatedAt` or its blocks change) or 10 s pass; then the buttons work again with
 * "No answer yet. Try again?".
 */

/** How long a click waits for the bot's update before the buttons work again. */
export const CARD_ANSWER_MS = 10_000;

export type ClickState =
  | { phase: "sending"; actionId: string; baseline: string }
  | { phase: "sent"; actionId: string; sentTo: string; baseline: string; at: number }
  | { phase: "timeout" }
  | { phase: "error"; text: string };

/** Whether the buttons are held (a click on its way or waiting for the bot). */
export const isWaiting = (state: ClickState | null | undefined) => state?.phase === "sending" || state?.phase === "sent";

/** The line under the buttons for a state (null: none). */
export function clickNote(state: ClickState | null | undefined): { text: string; tone: "wait" | "quiet" | "error" } | null {
  if (!state) return null;
  if (state.phase === "sending") return { text: "Sending…", tone: "wait" };
  if (state.phase === "sent") return { text: `Sent to ${state.sentTo}…`, tone: "wait" };
  if (state.phase === "timeout") return { text: "No answer yet. Try again?", tone: "quiet" };
  return { text: state.text, tone: "error" };
}

/** A refused click in words: what the person can do about it. */
export function clickErrorText(status: number | null, code: string | null, retryAfter: number | null, offline = false): string {
  if (status === 404) return "This button no longer works.";
  if (code === "CHANNEL_ARCHIVED") return "This conversation is archived, so its buttons no longer work.";
  if (status === 429 || code === "RATE_LIMITED") return retryAfter ? `Too many clicks. Try again in ${retryAfter} ${retryAfter === 1 ? "second" : "seconds"}.` : "Too many clicks. Try again in a moment.";
  if (status === 403) return "You can't use the buttons here.";
  if (status === null) return offline ? "You appear to be offline." : "Couldn't reach Nook. Try again.";
  if (status >= 500) return "The server did not answer. Try again in a moment.";
  return "The click was not sent. Try again.";
}

/**
 * The tab's click states, by message id (a row scrolled away and back, or the same card in the thread
 * pane and the timeline, shows the same state). Listeners re-render the cards.
 */
export class CardClicks {
  private states = new Map<string, ClickState>();
  private listeners = new Set<() => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(private readonly waitMs = CARD_ANSWER_MS) {}

  get = (messageId: string): ClickState | null => this.states.get(messageId) ?? null;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(messageId: string, state: ClickState | null) {
    const timer = this.timers.get(messageId);
    if (timer !== undefined) { clearTimeout(timer); this.timers.delete(messageId); }
    if (state) this.states.set(messageId, state); else this.states.delete(messageId);
    for (const listener of [...this.listeners]) listener();
  }

  /** A click started (before the server answers). */
  start(messageId: string, actionId: string, baseline: string) { this.set(messageId, { phase: "sending", actionId, baseline }); }

  /** The server took it: wait for the bot, at most `waitMs`. */
  sent(messageId: string, sentTo: string, now = Date.now()) {
    const current = this.states.get(messageId);
    if (current?.phase !== "sending") return;
    this.set(messageId, { phase: "sent", actionId: current.actionId, sentTo, baseline: current.baseline, at: now });
    this.timers.set(messageId, setTimeout(() => {
      this.timers.delete(messageId);
      if (this.states.get(messageId)?.phase === "sent") this.set(messageId, { phase: "timeout" });
    }, this.waitMs));
  }

  /** Refused: the reason under the card; the buttons work again. */
  failed(messageId: string, text: string) { this.set(messageId, { phase: "error", text }); }

  /** The card as it is now: a new version ends a wait (the bot answered); returns whether it changed the state. */
  seen(messageId: string, version: string): boolean {
    const current = this.states.get(messageId);
    if (!current) return false;
    if (isWaiting(current) && "baseline" in current && current.baseline !== version) { this.set(messageId, null); return true; }
    return false;
  }

  /** Forgets one message's state (the note dismissed by a new click elsewhere, tests). */
  clear(messageId: string) { if (this.states.has(messageId)) this.set(messageId, null); }
  reset() { for (const timer of this.timers.values()) clearTimeout(timer); this.timers.clear(); this.states.clear(); }
}
