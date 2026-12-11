import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { ActionElement, MessageBlock } from "../../shared/messageBlocks";
import type { MessageView } from "../../shared/messages";
import type { ConfirmRequest } from "../ui/useConfirm";
import { cardVersion, linkTarget, shownElements } from "./cardActionsModel";
import { lazyPart, warmLater } from "./lazyPart";
import { hasKnownBlock } from "./timelineModel";

/**
 * MSG-I (D1617): what of `nook.blocks/v1` cards stays in the main Messages chunk. The card renderer
 * itself (Blocks.tsx, with its buttons' glue) is a part: fetched at idle with Messages, and before the
 * first paint of a timeline that shows a card (`useCardsHeld` keeps it "loading" for that moment, so
 * the card is there on first paint and nothing moves when the code arrives).
 */

/** The confirm a button with `confirm` asks through (the app's dialog, never the browser's). */
export type CardConfirm = (request: ConfirmRequest) => Promise<boolean>;
/** Where a card's buttons work: the message, its card's version, and why they are off (null: they work). */
export type CardHost = { messageId: string; version: string; blocked: string | null; confirm: CardConfirm };

/** A card's live host in a conversation: its buttons click through that place's access (null: no buttons on this message). */
export function useCardHost(message: { id: string; updatedAt?: string | null; blocks?: readonly MessageBlock[] | null }, blocked: string | null, confirm: CardConfirm | undefined): CardHost | null {
  const hasActions = Boolean(message.blocks?.some((block) => block.type === "actions"));
  const version = hasActions ? cardVersion(message) : "";
  return useMemo(() => hasActions && confirm ? { messageId: message.id, version, blocked, confirm } : null, [hasActions, message.id, version, blocked, confirm]);
}

const loadCardActions = () => import("./CardActions");
const CardActions = lazyPart("cardactions", () => loadCardActions().then((module) => module.CardActions), { wait: (props) => <ActionsPlaceholder elements={props.elements} live={props.host !== null} /> });
const CardChoiceLine = lazyPart("cardactions", () => loadCardActions().then((module) => module.CardChoiceLine));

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

/** The card code with its buttons' parts handed in (Blocks.tsx imports nothing of this chunk). */
let blocksImport = () => import("./Blocks");
/** Test hook: how the card code is imported (null restores it). */
export const setBlocksImportForTests = (load: typeof blocksImport | null) => { blocksImport = load ?? (() => import("./Blocks")); };
export const loadBlocks = () => blocksImport().then((module) => { module.setCardParts({ CardActions, CardChoiceLine }); return module; });
/** The card renderer, as a part (its own Suspense and failure notice; rendered directly once loaded). */
export const BlockCard = lazyPart("blocks", () => loadBlocks().then((module) => module.BlockCard));
// At idle with Messages; the buttons' code (a few KB) right after, so the first card with buttons usually finds it there.
warmLater(BlockCard.preload, CardActions.preload, CardChoiceLine.preload);

/** The signed-in person: click states and "You chose" lines are theirs alone (another person in the tab starts empty, D1578). */
export const setCardUser = (userId: string | null) => { void loadCardActions().then((module) => module.cardClicks.forUser(userId)).catch(() => undefined); };

/** MSG-J (D1620): the longest the first paint waits for the card code. */
export const CARD_HOLD_MS = 1500;

const showsCard = (message:Pick<MessageView, "blocks" | "forward">) =>
  Boolean((message.blocks?.length && hasKnownBlock(message.blocks)) || (message.forward?.blocks?.length && hasKnownBlock(message.forward.blocks)));

/**
 * MSG-I (D1617): whether a timeline's first paint waits for the card code: only while it is neither in
 * nor failed, the timeline has loaded, it has not been shown yet, and one of its messages shows a card.
 * Fetches the code at once then (a local chunk: a few milliseconds, in parallel with the rest). After the
 * first paint it never holds again (a card arriving later finds the code fetched at idle).
 */
export function useCardsHeld(loaded: boolean, messages: readonly Pick<MessageView, "blocks" | "forward">[]): boolean {
  const settled = BlockCard.useSettled();
  const shown = useRef(false);
  // MSG-J (D1620): a fetch that neither arrives nor fails (a stalled network) holds the rows at most
  // CARD_HOLD_MS; they then paint and the card fills in when its code comes (the one accepted shift).
  const [stalled, setStalled] = useState(false);
  const held = loaded && !settled && !stalled && !shown.current && messages.some(showsCard);
  useEffect(() => {
    if (!held) return undefined;
    void BlockCard.preload();
    const timer = window.setTimeout(() => setStalled(true), CARD_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [held]);
  useEffect(() => { if (loaded && !held) shown.current = true; }, [loaded, held]);
  return held;
}
