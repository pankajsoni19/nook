import { useEffect, useId, useMemo, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";
import { CircleAlert, ExternalLink, LoaderCircle } from "lucide-react";
import type { ActionElement, ButtonElement, MessageBlock } from "../../shared/messageBlocks";
import { api, ApiError } from "../api";
import type { RenderContext } from "../chat/markdown/render";
import type { CardHost } from "./cardHost";
import { cardVersion, linkTarget, shownElements } from "./cardActionsModel";
import { CardClicks, choiceLine, clickErrorText, clickNote, isWaiting } from "./cardClicksModel";
import { retryAfterSeconds } from "./api";

/**
 * A card's buttons and link buttons (docs/plan/MESSAGES.md §9.1, D1570), loaded with the first card that
 * has them (Blocks.tsx draws same-size placeholders meanwhile, so nothing moves). A button click names
 * only the message and the button's `actionId`; the server reads the value from the stored card. The
 * line under the buttons says what happened: "Sending…", "Sent to Deploy Bot…" until the bot changes the
 * card or 10 s pass ("No answer yet. Try again?"), or why the click was refused. Link buttons open the
 * external-link sheet (https only; anything else is plain text). Clicks never reach the row's own
 * handlers; keys they do not handle (Escape, Alt+↑/↓) still do (review MSG-D B6).
 *
 * D1578: the person who clicked sees "You chose Reject · 1:45" under the card for the session
 * (`CardChoiceLine`, drawn by Blocks.tsx even after the bot's update took the buttons away).
 */

/** The tab's click states (one per message: the same card in a thread and the timeline agrees). */
export const cardClicks = new CardClicks();
/** Tests: forget every click state. */
export const resetCardClicksForTests = () => cardClicks.reset();

const stop = (event: MouseEvent | PointerEvent) => event.stopPropagation();
/** Only the keys a button acts on stay with it: Escape closes the pane, Alt+↑/↓ switches channels. */
const stopActivation = (event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); };

/** A card whose message was replaced or removed since it was drawn: the conversation fetches it again (review MSG-D B6). */
export const CARD_STALE_EVENT = "msg:card-stale";

async function click(host: CardHost, button: ButtonElement) {
  const confirm = button.confirm;
  if (confirm && !await host.confirm({ title: confirm.title, message: confirm.text, confirmLabel: button.text, danger: button.style === "danger" })) return;
  cardClicks.start(host.messageId, button.actionId, host.version, button.text);
  try {
    const result = await api<{ ok: true; sentTo: string }>(`/messages/messages/${encodeURIComponent(host.messageId)}/actions`, { method: "POST", body: JSON.stringify({ actionId: button.actionId }) });
    cardClicks.sent(host.messageId, result.sentTo || "the app");
  } catch (reason) {
    const status = reason instanceof ApiError ? reason.status : null;
    const code = reason instanceof ApiError ? (reason.payload as { code?: unknown } | undefined)?.code : null;
    cardClicks.failed(host.messageId, clickErrorText(status, typeof code === "string" ? code : null, retryAfterSeconds(reason), typeof navigator !== "undefined" && navigator.onLine === false));
    // The card was replaced (its button is gone): the current card is fetched, so it shows.
    if (status === 404 && typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CARD_STALE_EVENT, { detail: { messageId: host.messageId } }));
  }
}

export function CardActions({ elements, host, context, first = true }: { elements: readonly ActionElement[]; host: CardHost | null; context: RenderContext; /** The first actions block of the card (it carries the note). */ first?: boolean }) {
  const reasonId = useId();
  const messageId = host?.messageId ?? "";
  const state = useSyncExternalStore(cardClicks.subscribe, () => messageId ? cardClicks.get(messageId) : null, () => null);
  // The bot changed the card (a `message.updated` frame): a wait for it ends, and an earlier note goes.
  const version = host?.version ?? "";
  useEffect(() => { if (messageId) cardClicks.seen(messageId, version); }, [messageId, version]);
  const shown = shownElements(elements, host ? "live" : "copy");
  if (!shown.length) return null;
  const waiting = isWaiting(state);
  const blocked = host?.blocked ?? null;
  // One line per card, under its first row of buttons.
  const note = first ? clickNote(state) : null;
  return <div className="msg-card-actions-block">
    <div className={`msg-card-actions${blocked ? " is-blocked" : ""}${waiting ? " is-holding" : ""}`} role="group" aria-label="Card actions" data-reason={blocked ?? undefined} aria-busy={waiting || undefined}>
      {shown.map((element, index) => {
        if (element.type === "link") {
          const href = linkTarget(element.url);
          if (!href) return <span key={index} className="msg-card-link-text">{element.text}</span>;
          return <a key={index} className="msg-button msg-card-button msg-card-link" href={href} target="_blank" rel="noopener noreferrer" title={href}
            onPointerDown={stop} onKeyDown={stopActivation} onClick={(event) => { event.stopPropagation(); event.preventDefault(); context.onExternalLink(href); }}>
            <span className="msg-card-button-text">{element.text}</span><ExternalLink aria-hidden="true" />
          </a>;
        }
        const pending = waiting && state && "actionId" in state && state.actionId === element.actionId;
        const off = Boolean(blocked) || waiting;
        return <button key={index} type="button" className={`msg-button msg-card-button${element.style === "primary" ? " msg-button-primary" : element.style === "danger" ? " msg-card-danger" : ""}${pending ? " is-pending" : ""}`}
          aria-disabled={off || undefined} title={blocked ?? undefined} aria-describedby={blocked ? reasonId : undefined}
          onPointerDown={stop} onKeyDown={stopActivation}
          onClick={(event) => { event.stopPropagation(); if (!host || off) return; void click(host, element); }}>
          {pending && <LoaderCircle className="msg-spin" aria-hidden="true" />}<span className="msg-card-button-text">{element.text}</span>
        </button>;
      })}
      {blocked && <span id={reasonId} className="msg-card-reason" role="tooltip">{blocked}</span>}
    </div>
    {note && <p className={`msg-card-action-note msg-card-note-${note.tone}`} role={note.tone === "error" ? "alert" : "status"}>
      {note.tone === "error" ? <CircleAlert aria-hidden="true" /> : note.tone === "wait" ? <LoaderCircle className="msg-spin" aria-hidden="true" /> : null}<span>{note.text}</span>
    </p>}
  </div>;
}

/** D1578: "You chose Reject · 1:45" for the person who clicked (null for everyone else, and while the click is on its way). */
export function CardChoiceLine({ messageId, blocks, updatedAt }: { messageId: string; blocks: readonly MessageBlock[]; updatedAt: string | null }) {
  const choice = useSyncExternalStore(cardClicks.subscribe, () => cardClicks.choice(messageId), () => null);
  const state = useSyncExternalStore(cardClicks.subscribe, () => cardClicks.get(messageId), () => null);
  // The bot's update may take the buttons away (no CardActions left to see it): the wait ends here too.
  const version = useMemo(() => state ? cardVersion({ updatedAt, blocks }) : "", [state, updatedAt, blocks]);
  useEffect(() => { if (state && version) cardClicks.seen(messageId, version); }, [messageId, version, state]);
  if (!choice || isWaiting(state)) return null;
  return <p className="msg-card-choice" role="status">{choiceLine(choice)}</p>;
}
