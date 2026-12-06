/**
 * Card button clicks (docs/plan/MESSAGES.md §9.1, D1570, D1578): the per-message click state and what
 * its line says. Pure; loaded with CardActions.tsx (never with the main Messages chunk).
 *
 * A click shows "Sending…" at once (so the line under the buttons appears with the click itself), then
 * "Sent to {name}…" with the whole group disabled, until the bot changes the card (a `message.updated`
 * frame: the message's `updatedAt` or its blocks change) or 10 s pass; then the buttons work again with
 * "No answer yet. Try again?". A request that hangs gives up after 15 s ("sending" has its own limit).
 * A note ("No answer yet", "This button no longer works") goes when the card changes after it was set.
 *
 * D1578: the person who clicked keeps a line under the card for the session, "You chose Reject · 1:45",
 * from the button's own text (what everyone sees is up to the bot's update of the card). Every state is
 * the signed-in person's: a different person (sign-out, another account in the tab) starts empty.
 */

/** How long a click waits for the bot's update before the buttons work again. */
export const CARD_ANSWER_MS = 10_000;
/** How long the click request itself may take before the buttons work again (a hung request, review MSG-D B6). */
export const CARD_SENDING_MS = 15_000;

export type ClickState =
  | { phase: "sending"; actionId: string; text: string; baseline: string }
  | { phase: "sent"; actionId: string; sentTo: string; baseline: string; at: number }
  | { phase: "timeout"; baseline: string }
  | { phase: "error"; text: string; baseline: string };

/** What the clicker chose (D1578): the button's text and when the server took it. */
export type CardChoice = { text: string; at: number };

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

/** "You chose Reject · 1:45" (D1578). */
export function choiceLine(choice: CardChoice, locale?: string): string {
  return `You chose ${choice.text} · ${new Date(choice.at).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })}`;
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
 * Whether `version` is a later card than `baseline` (versions are "<updatedAt>|<blocks>", cardVersion):
 * a copy drawn from an older fetch (the Threads view) mounting later never ends a newer wait.
 */
export function newerCard(version: string, baseline: string): boolean {
  if (version === baseline) return false;
  const at = version.split("|")[0] ?? "";
  const before = baseline.split("|")[0] ?? "";
  return at === before ? true : at > before;
}

/**
 * The tab's click states, by message id (a row scrolled away and back, or the same card in the thread
 * pane and the timeline, shows the same state). Listeners re-render the cards.
 */
export class CardClicks {
  private states = new Map<string, ClickState>();
  private choices = new Map<string, CardChoice>();
  private listeners = new Set<() => void>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private user: string | null = null;
  constructor(private readonly waitMs = CARD_ANSWER_MS, private readonly sendingMs = CARD_SENDING_MS) {}

  get = (messageId: string): ClickState | null => this.states.get(messageId) ?? null;
  choice = (messageId: string): CardChoice | null => this.choices.get(messageId) ?? null;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private emit() { for (const listener of [...this.listeners]) listener(); }
  private set(messageId: string, state: ClickState | null) {
    const timer = this.timers.get(messageId);
    if (timer !== undefined) { clearTimeout(timer); this.timers.delete(messageId); }
    if (state) this.states.set(messageId, state); else this.states.delete(messageId);
    this.emit();
  }

  /** The signed-in person: a different one starts with no states and no "You chose" lines. */
  forUser(userId: string | null) {
    if (this.user === userId) return;
    this.user = userId;
    this.reset();
    this.emit();
  }

  /** A click started (before the server answers); a request that hangs gives up after `sendingMs`. */
  start(messageId: string, actionId: string, baseline: string, text = "") {
    this.set(messageId, { phase: "sending", actionId, text, baseline });
    this.timers.set(messageId, setTimeout(() => {
      this.timers.delete(messageId);
      const current = this.states.get(messageId);
      if (current?.phase === "sending") this.set(messageId, { phase: "error", text: "Nook did not answer. Try again.", baseline: current.baseline });
    }, this.sendingMs));
  }

  /** The server took it: wait for the bot, at most `waitMs`; the clicker's choice is kept (D1578). */
  sent(messageId: string, sentTo: string, now = Date.now()) {
    const current = this.states.get(messageId);
    if (current?.phase !== "sending") return;
    if (current.text) this.choices.set(messageId, { text: current.text, at: now });
    this.set(messageId, { phase: "sent", actionId: current.actionId, sentTo, baseline: current.baseline, at: now });
    this.timers.set(messageId, setTimeout(() => {
      this.timers.delete(messageId);
      const state = this.states.get(messageId);
      if (state?.phase === "sent") this.set(messageId, { phase: "timeout", baseline: state.baseline });
    }, this.waitMs));
  }

  /** Refused: the reason under the card; the buttons work again. */
  failed(messageId: string, text: string) {
    const current = this.states.get(messageId);
    this.set(messageId, { phase: "error", text, baseline: current && "baseline" in current ? current.baseline : "" });
  }

  /**
   * The card as it is now: a LATER version ends a wait (the bot answered) and clears a note set before
   * it ("No answer yet", "This button no longer works"); returns whether it changed the state.
   */
  seen(messageId: string, version: string): boolean {
    const current = this.states.get(messageId);
    if (!current) return false;
    if (newerCard(version, current.baseline)) { this.set(messageId, null); return true; }
    return false;
  }

  /** Forgets one message's state (the note dismissed by a new click elsewhere, tests). */
  clear(messageId: string) { if (this.states.has(messageId)) this.set(messageId, null); }
  reset() { for (const timer of this.timers.values()) clearTimeout(timer); this.timers.clear(); this.states.clear(); this.choices.clear(); }
}
