import { memo, Suspense, useLayoutEffect, useMemo, useRef } from "react";
import { ExternalLink } from "lucide-react";
import type { ActionElement, MessageBlock } from "../../shared/messageBlocks";
import { Markdown, type RenderContext } from "../chat/markdown/render";
import type { ConfirmRequest } from "../ui/useConfirm";
import { cardVersion, linkTarget, shownElements } from "./cardActionsModel";
import { lazyPart, preloadPart } from "./lazyPart";

/**
 * `nook.blocks/v1` cards (docs/plan/MESSAGES.md §5.5, D1504, T764): each block type is a fixed React
 * component, so every string a key or an integration sent is React text (or Markdown through Chat's
 * renderer, which builds elements from tokens and keeps links to http(s), mailto, and Nook paths).
 * Nothing is fetched and no HTML string is ever produced. The card reuses the Markdown styles for its
 * code blocks and tables (`.chat-md-pre`, `.chat-md-table`) so they scroll inside the card.
 *
 * MSG-D (D1570): an `actions` block's buttons and links come from CardActions.tsx, loaded with the first
 * such card (and fetched as soon as Messages loads); until it arrives the same buttons are drawn inert
 * with the same classes, so the card never changes size when it does. `host` is the live conversation
 * (the timeline, a thread, the Pins pane, the Threads view); without it the card is a copy (a forward,
 * a preview) and shows its links only.
 */

/** Where a card's buttons work: the message, its card's version, and why they are off (null: they work). */
/** The confirm a button with `confirm` asks through (the app's dialog, never the browser's). */
export type CardConfirm = (request: ConfirmRequest) => Promise<boolean>;
export type CardHost = { messageId: string; version: string; blocked: string | null; confirm: CardConfirm };

/** A card's live host in a conversation: its buttons click through that place's access (null: no buttons on this message). */
export function useCardHost(message: { id: string; updatedAt?: string | null; blocks?: readonly MessageBlock[] | null }, blocked: string | null, confirm: CardConfirm | undefined): CardHost | null {
  const hasActions = Boolean(message.blocks?.some((block) => block.type === "actions"));
  const version = hasActions ? cardVersion(message) : "";
  return useMemo(() => hasActions && confirm ? { messageId: message.id, version, blocked, confirm } : null, [hasActions, message.id, version, blocked, confirm]);
}

const loadCardActions = () => import("./CardActions");
const CardActions = lazyPart("cardactions", () => loadCardActions().then((module) => module.CardActions));
const CardChoiceLine = lazyPart("cardactions", () => loadCardActions().then((module) => module.CardChoiceLine));
/** The signed-in person: click states and "You chose" lines are theirs alone (another person in the tab starts empty, D1578). */
export const setCardUser = (userId: string | null) => { void loadCardActions().then((module) => module.cardClicks.forUser(userId)).catch(() => undefined); };
// Fetched with Messages (a few KB): the first card with buttons usually finds it there.
if (typeof window !== "undefined") window.setTimeout(() => preloadPart("cardactions", loadCardActions), 0);

/** The buttons as CardActions draws them, inert, while its code loads (same classes: same size). */
function ActionsPlaceholder({ elements, live }: { elements: readonly ActionElement[]; live: boolean }) {
  const shown = shownElements(elements, live ? "live" : "copy");
  if (!shown.length) return null;
  return <div className="msg-card-actions-block" aria-hidden="true"><div className="msg-card-actions">
    {shown.map((element, index) => element.type === "link"
      ? linkTarget(element.url) ? <span key={index} className="msg-button msg-card-button msg-card-link"><span className="msg-card-button-text">{element.text}</span><ExternalLink /></span> : <span key={index} className="msg-card-link-text">{element.text}</span>
      : <span key={index} className={`msg-button msg-card-button${element.style === "primary" ? " msg-button-primary" : element.style === "danger" ? " msg-card-danger" : ""}`}><span className="msg-card-button-text">{element.text}</span></span>)}
  </div></div>;
}

const cellText = (value: string | number | boolean | null) => value === null ? "" : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);

function Block({ block, context, host, first }: { block: MessageBlock; context: RenderContext; host: CardHost | null; first: boolean }) {
  switch (block.type) {
    case "header":
      return <p className="msg-card-header">{block.text}</p>;
    case "section":
      return <div className="msg-card-section">
        {block.text && <Markdown text={block.text} context={context} />}
        {block.fields && <dl className="msg-card-fields">
          {block.fields.map((field, index) => <div key={index} className="msg-card-field"><dt>{field.label}</dt><dd>{field.value || "—"}</dd></div>)}
        </dl>}
      </div>;
    case "divider":
      return <hr className="msg-card-divider" />;
    case "context":
      return <p className="msg-card-context">{block.elements.map((element, index) => <span key={index}>{element}</span>)}</p>;
    case "table":
      return <div className="chat-md-table msg-card-table" tabIndex={0} role="region" aria-label="Table">
        <table>
          <thead><tr>{block.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}>{cellText(cell)}</td>)}</tr>)}</tbody>
        </table>
      </div>;
    case "code":
      return <div className="chat-md-pre msg-card-code">
        {block.language && <div className="chat-md-pre-bar"><span>{block.language}</span></div>}
        <pre tabIndex={0}><code>{block.text}</code></pre>
      </div>;
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{item}</li>);
      return block.style === "number" ? <ol className="msg-card-list">{items}</ol> : <ul className="msg-card-list">{items}</ul>;
    }
    case "status":
      return <p className="msg-card-status-row"><span className={`msg-card-status msg-tone-${block.tone}`}><span className="msg-card-status-dot" aria-hidden="true" />{block.label}</span></p>;
    case "actions":
      return <Suspense fallback={<ActionsPlaceholder elements={block.elements} live={host !== null} />}><CardActions elements={block.elements} host={host} context={context} first={first} /></Suspense>;
    default:
      // An unknown block (a newer schema version): nothing, the message's text is the fallback.
      return null;
  }
}

/**
 * The card: the blocks in order, at most 680 px wide. `choiceId` (a live message): the clicker's "You
 * chose …" line under it (D1578). When the bot replaces a card whose button had focus, focus goes to the
 * new card's first usable button (or the card), not the page (review MSG-D B6).
 */
export const BlockCard = memo(function BlockCard({ blocks, context, host = null, choiceId = null, updatedAt = null }: { blocks: readonly MessageBlock[]; context: RenderContext; host?: CardHost | null; choiceId?: string | null; updatedAt?: string | null }) {
  const firstActions = blocks.findIndex((block) => block.type === "actions");
  const ref = useRef<HTMLDivElement>(null);
  const focusInside = useRef(false);
  useLayoutEffect(() => {
    const card = ref.current;
    if (!focusInside.current || !card) return;
    const active = document.activeElement;
    if (active && active !== document.body && card.contains(active)) return;
    if (active && active !== document.body) { focusInside.current = false; return; }
    const target = card.querySelector<HTMLElement>("button:not([aria-disabled='true']):not([disabled]), a[href]") ?? card;
    target.focus({ preventScroll: true });
  }, [blocks]);
  return <div ref={ref} className="msg-card chat-md" tabIndex={-1}
    onFocus={() => { focusInside.current = true; }}
    onBlur={(event) => {
      const left = event.target;
      // A button removed by the bot's update blurs as it goes: that focus is moved on, not dropped.
      queueMicrotask(() => { if (left.isConnected && !ref.current?.contains(document.activeElement)) focusInside.current = false; });
    }}>
    {blocks.map((block, index) => <Block key={index} block={block} context={context} host={host} first={index === firstActions} />)}
    {choiceId && <Suspense fallback={null}><CardChoiceLine messageId={choiceId} blocks={blocks} updatedAt={updatedAt} /></Suspense>}
  </div>;
});
