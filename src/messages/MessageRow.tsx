import { createContext, memo, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type TouchEvent as ReactTouchEvent } from "react";
import { Bell, BellOff, CircleAlert, CircleDot, CircleSlash, Copy, CornerUpRight, Forward, Link, LoaderCircle, MessageSquareText, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, SmilePlus, Trash2, Webhook, X } from "lucide-react";
import { REACTIONS } from "../../shared/reactions";
import type { MessageAuthor, MessageFile, MessagePreview, MessageView } from "../../shared/messages";
import { Avatar } from "../ui/Avatar";
import { ReactionPicker } from "../ui/ReactionPicker";
import { MoreMenu } from "../ui/MoreMenu";
import { EMOJI_LOAD_FAILED, emojiCatalogIfLoaded, loadEmojiCatalog, useEmojiCatalog } from "../ui/emojiData";
import { preloadEmojiPicker } from "../ui/emojiPickerLazy";
import type { RenderContext } from "../chat/markdown/render";
import { BlockCard, useCardHost, type CardConfirm } from "./cardHost";
import { failureText } from "./api";
import { isTouchDevice } from "./composerModel";
import { echoPainted } from "./perf";
import { MessageMarkdown } from "./MessageText";
import { MessageReactions } from "./MessageReactions";
import { displayMentions, NO_MENTIONS, type ChannelMentionRule } from "../ui/mentions/mentionTokensModel";
import { needsCatalog, reactionCapReached, reactionGlyphOf, reactionKeyForGlyph } from "./reactionModel";
import { useMessagesState, type MessagesStore } from "./store";
import { summaryTiles, thinkingName } from "./storeModel";
import { droppedText, fullTimeLabel, hasKnownBlock, lastReplyLabel, repliesLabel, systemText, timeLabel, type PendingMessage } from "./timelineModel";
import { MessageFiles, NotSharedFiles } from "./MessageFiles";
import { forwardSourceLabel } from "./forwardModel";
import { AgentAvatar } from "./agentAvatar";
import { lazyPart, onIntent, warmLater, warmOn } from "./lazyPart";

/**
 * MSG-E: an agent's "Thinking…" block and the refusal sentence (AgentParts), and previews of Nook links
 * (PreviewCards), load outside the Messages chunk; both are fetched with Messages, and while they load
 * their place is reserved at its exact height (nothing moves when they arrive).
 */
const loadAgentParts = () => import("./AgentParts");
const AgentState = lazyPart("agentparts", () => loadAgentParts().then((module) => module.AgentState), { wait: (props) => <div style={{ minHeight: props.message.agent?.state === "running" ? 64 : 22 }} /> });
const AgentRefusal = lazyPart("agentparts", () => loadAgentParts().then((module) => module.AgentRefusal));
const loadPreviews = () => import("./PreviewCards");
const PreviewCards = lazyPart("previewcards", () => loadPreviews().then((module) => module.PreviewCards), { quiet: true, wait: (props) => <div className="msg-previews-wait" style={{ height: previewsHeight(props.previews.length), margin: "6px 0 2px" }} /> });
/** MSG-F (the chunk budget, D1594): the inline edit box, fetched with the others (the row shows the message until it is there).
 * The full reaction picker's glue and the note under your own message after a post (D1538) travel with it. */
let rowPartsImport = () => import("./RowParts");
export const loadRowParts = () => rowPartsImport();
/** Test hook: how the row's parts are imported (null restores it). */
export const setRowPartsImportForTests = (load: typeof rowPartsImport | null) => { rowPartsImport = load ?? (() => import("./RowParts")); };
/** MSG-F review (H1, D1604): until the box's code is there, a stand-in of the same shape takes the focus and the keys. */
// MSG-J (D1620): when its code cannot load, the notice sits inside the stand-in (the box keeps its place and what was typed).
const EditBox = lazyPart("rowparts", () => loadRowParts().then((module) => module.EditBox), { frame: (props: { message: MessageView }, notice) => <EditStandIn {...props} notice={notice} /> }, (props: { message: MessageView }) => <EditStandIn {...props} />);
const PostNoticeBar = lazyPart("rowparts", () => loadRowParts().then((module) => module.PostNoticeBar));
type PickerProps = Parameters<typeof import("./RowParts").FullReactionPicker>[0];
export const FullReactionPicker = lazyPart("rowparts", () => loadRowParts().then((module) => module.FullReactionPicker), false, (props: PickerProps) => <PickerStandIn sheet={props.sheet ?? false} onClose={props.onClose} />);
/** The full picker's place while its code loads (normally fetched long before): its own loading line. */
export const emojiLoading = (sheet: boolean) => <div className={`msg-emoji-loading${sheet ? " msg-emoji-loading-sheet" : ""}`} role="status"><LoaderCircle className="msg-spin" aria-hidden="true" /><span>Loading emoji…</span></div>;
// Fetched at idle once Messages has painted, and at once on intent: a pointer on a row (its edit box, picker,
// post notice), focus in a composer (ArrowUp edits), a pointer on Add reaction (the emoji set as well).
warmLater(PreviewCards.preload, AgentState.preload, AgentRefusal.preload, EditBox.preload, FullReactionPicker.preload, PostNoticeBar.preload);
onIntent("row", EditBox.preload, FullReactionPicker.preload);
onIntent("composer", EditBox.preload);
onIntent("react", FullReactionPicker.preload, preloadEmojiPicker);

/**
 * The edit box's stand-in (H1): the same form, textarea and rows, holding the message's text; it takes
 * the focus at once, and the box, when it mounts, takes over its text, selection and focus
 * (`takeStandIn`), so nothing typed is lost or lands in the composer, and nothing moves.
 */
let standIn: { id: string; element: HTMLTextAreaElement; taken: boolean } | null = null;
/**
 * MSG-J (D1620): what was typed into a stand-in that went away without the box taking it over (its code
 * failed and the notice's stand-in replaced it, or a Retry's): the next stand-in, or the box, starts from it.
 */
const keptStandIns = new Map<string, { value: string; start: number; end: number }>();
export const forgetStandIns = () => keptStandIns.clear();
export function takeStandIn(id: string) {
  const element = standIn?.id === id ? standIn.element : null;
  const kept = keptStandIns.get(id);
  keptStandIns.delete(id);
  if (element) { standIn!.taken = true; return { value: element.value, start: element.selectionStart, end: element.selectionEnd, focused: document.activeElement === element }; }
  // The stand-in was not mounted when the box arrived (a Retry that resolved at once): what it held, focused.
  return kept ? { ...kept, focused: true } : null;
}
function EditStandIn({ message, notice = null }: { message: MessageView; notice?: ReactNode }) {
  const actions = useRowActions();
  const ref = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [kept] = useState(() => keptStandIns.get(message.id) ?? null);
  const [text] = useState(() => kept?.value ?? displayMentions(editDrafts.get(message.id)?.markdown ?? message.markdown, message.mentions).text);
  /** Escape or Cancel: the edit ends as in the loaded box (D1607: nothing is kept). */
  const closed = useRef(false);
  const close = () => { closed.current = true; keptStandIns.delete(message.id); actions.onCancelEdit(); };
  useLayoutEffect(() => {
    const element = ref.current!;
    standIn = { id: message.id, element, taken: false };
    // MSG-J: with the failure notice, focus goes to its button (Retry, or Reload after a second failure).
    const action = notice ? formRef.current?.querySelector<HTMLButtonElement>(".msg-part-failed button") : null;
    if (action) action.focus({ preventScroll: true });
    else element.focus({ preventScroll: true });
    element.setSelectionRange(kept?.start ?? text.length, kept?.end ?? text.length);
    grow(element);
    return () => {
      if (standIn?.element !== element) return;
      if (!standIn.taken && !closed.current) keptStandIns.set(message.id, { value: element.value, start: element.selectionStart, end: element.selectionEnd });
      standIn = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return <form ref={formRef} className={`msg-edit${notice ? " msg-edit-failed" : ""}`} noValidate onSubmit={(event) => event.preventDefault()}
    onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); } }}>
    <textarea ref={ref} className="msg-edit-input" defaultValue={text} rows={1} aria-label="Edit message"
      // Kept as typed: a stand-in that replaces this one (the notice's, a Retry's) renders before this one is gone.
      onInput={(event) => { const element = event.currentTarget; grow(element); keptStandIns.set(message.id, { value: element.value, start: element.selectionStart, end: element.selectionEnd }); }}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) event.preventDefault(); }} />
    {notice ?? <div className="msg-format-wrap msg-format-loading" aria-hidden="true"><div className="msg-format-bar" /></div>}
    <div className="msg-edit-actions"><span className="msg-edit-hint">Escape to cancel · Enter to save</span>
      <button type="button" className="msg-button" onClick={close}>Cancel</button><button type="submit" className="msg-button msg-button-primary" disabled={Boolean(notice)}>Save</button></div>
  </form>;
}

/**
 * M2 (D1604): printable keys typed while the full picker loads are held (they reach nothing else) and go
 * into its search field once it is there (`takeHeldKeys`). Held while any picker place is mounted; one
 * that closes for good drops them.
 */
let held: string | null = null;
let holders = 0;
const holdKey = (event: KeyboardEvent) => {
  if (held === null || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (event.key.length === 1) held += event.key;
  else if (event.key === "Backspace") held = held.slice(0, -1);
  else return;
  event.preventDefault();
  event.stopPropagation();
};
export function takeHeldKeys() {
  const text = held ?? "";
  held = null;
  window.removeEventListener("keydown", holdKey, true);
  return text;
}
export function holdKeys() {
  if (held === null) { held = ""; window.addEventListener("keydown", holdKey, true); }
  holders += 1;
  return () => { holders -= 1; window.setTimeout(() => { if (holders === 0) takeHeldKeys(); }, 0); };
}
function PickerStandIn({ sheet, onClose }: { sheet: boolean; onClose: () => void }) {
  useLayoutEffect(holdKeys, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return emojiLoading(sheet);
}

/** A preview card is 52 px with 6 px between (previewCards.css): what the row reserves while their code loads. */
export const previewsHeight = (count: number) => count * 52 + (count - 1) * 6;
/** MSG-E (D1587): the previews drawn: only those whose href is a relative app path (anything else draws nothing). */
export const safePreviews = (previews: readonly MessagePreview[] | undefined) => (previews ?? []).filter((preview) => /^\/(?![/\\])\S*$/.test(preview.href)).slice(0, 3);
/** The person who ran an agent's reply (they, and managers, may delete it). */
export const runnerOf = (message: MessageView) => message.author?.kind === "agent" ? message.author.runBy?.id ?? null : null;

/**
 * One row of a timeline or a thread (docs/plan/MESSAGES.md §5.6 "Timeline", "Hover toolbar"): a full
 * row (36 px avatar, name, time) or a compact one under the same author (the time shows in the gutter
 * on hover), the Markdown body or an agent's card, "(edited)", reactions, and the thread summary.
 * On a computer a toolbar appears on hover or focus: React, Reply in thread, Edit (own), and ⋯ (Copy
 * link, Copy text, Mark unread, Delete). On a phone a long press or the row's ⋯ opens the action sheet.
 * Rows are memoised: a new message, a reaction, or an ack re-renders only the rows it touches.
 */

export type RowActions = {
  me: string;
  context: RenderContext;
  /** You may post here (a member): react, reply, edit and delete your own. */
  canPost: boolean;
  /** You may delete other people's messages (a manager). */
  canManage: boolean;
  /** The row is in a thread pane (no "Reply in thread", no thread summary). */
  inThread: boolean;
  onOpenThread: (message: MessageView) => void;
  onStartEdit: (message: MessageView) => void;
  onCancelEdit: () => void;
  onSaveEdit: (message: MessageView, markdown: string, removeFileIds?: string[]) => void;
  onDelete: (message: MessageView) => void;
  onMarkUnread: (message: MessageView) => void;
  onCopyLink: (message: MessageView) => void;
  onCopyText: (message: MessageView) => void;
  /** Toggles one reaction (a curated key or a catalog shortcode, D1542); rejects with the reason it failed. */
  onReact: (message: MessageView, emoji: string) => Promise<void>;
  onActionSheet: (message: MessageView, viaLongPress?: boolean) => void;
  onRetry: (clientId: string) => void;
  onDiscard: (clientId: string) => void;
  onPicking: (messageId: string | null) => void;
  /** MSG-B: follow or unfollow a top-level message's thread (D1540). */
  onFollow: (message: MessageView, on: boolean) => void;
  /** The store (each own row reads its post notice, D1538). */
  store: MessagesStore;
  /** You may add people to this conversation (a notice's "Add to channel"). */
  canAddPeople: boolean;
  /** "channel" or "conversation" (a DM). */
  where: "channel" | "conversation";
  /** You may use `@channel` here (the inline edit converts a typed one, D1545). */
  canMentionChannel: boolean;
  /** MSG-F (D1597): an edit that adds `@channel` in a large conversation asks first (edits notify the mentions they add). */
  channelRule?: ChannelMentionRule;
  askChannel?: (reach: number, opener: HTMLElement | null) => Promise<boolean>;
  onAddFromNotice: (message: MessageView, people: MessageAuthor[]) => Promise<void>;
  /** Opens a Messages link (a forward's "View"). */
  onOpenHref?: (href: string) => void;
  /** MSG-C (D1555): you may pin and unpin here; rejects with why it failed (PIN_LIMIT), said inline. */
  canPin?: boolean;
  onPin?: (message: MessageView, on: boolean) => Promise<void>;
  /** MSG-C (D1554): forward a message (anyone who can read it). */
  onForward?: (message: MessageView) => void;
  /** You are a member (Mark unread works in an archived channel too, D1556). */
  canMarkUnread?: boolean;
  /** A system line "pinned a message" opens the Pins panel. */
  onOpenPins?: () => void;
  /** "Share and send" on a send that asked about a file from Files (409 CONFIRM_REQUIRED). */
  onConfirmSend?: (clientId: string) => void;
  /** MSG-D (D1570): why a card's buttons are off here (archived, not joined, read-only), or null; and the confirm a button may ask for. */
  cardBlocked?: string | null;
  confirm?: CardConfirm;
};

export const RowActionsContext = createContext<RowActions | null>(null);
const useRowActions = () => useContext(RowActionsContext)!;

const LONG_PRESS_MS = 480;

/**
 * Long press on touch opens the action sheet (a move cancels it). The sheet opens while the finger is
 * still down; lifting it then makes the browser send a compatibility click at that spot, which landed on
 * the freshly mounted scrim and closed the sheet at once (B5, QA 390). So once the press fired: the
 * touchend is cancelled (no compatibility mouse events), and any click in the next moment is swallowed
 * before it reaches anything (`swallowClicks`); the sheet also ignores clicks in its first 400 ms.
 */
function useLongPress(onLongPress: () => void, enabled: boolean) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const clear = () => { if (timer.current !== null) window.clearTimeout(timer.current); timer.current = null; start.current = null; };
  useEffect(() => clear, []);
  if (!enabled) return {};
  return {
    onPointerDown: (event: ReactPointerEvent) => {
      if (event.pointerType !== "touch") return;
      fired.current = false;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => { timer.current = null; fired.current = true; swallowClicks(LONG_PRESS_CLICK_GRACE_MS); onLongPress(); }, LONG_PRESS_MS);
    },
    onPointerMove: (event: ReactPointerEvent) => {
      if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onTouchEnd: (event: ReactTouchEvent) => {
      if (fired.current && event.cancelable) event.preventDefault();
      fired.current = false;
    }
  };
}

/** How long after a long press fired a click is taken as the finger lifting, not a tap. */
export const LONG_PRESS_CLICK_GRACE_MS = 400;

/** Swallows clicks anywhere for `ms` (capture phase, before any handler sees them). */
export function swallowClicks(ms: number) {
  const until = performance.now() + ms;
  const stop = (event: MouseEvent) => {
    if (performance.now() > until) { window.removeEventListener("click", stop, true); return; }
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", stop, true);
  window.setTimeout(() => window.removeEventListener("click", stop, true), ms + 50);
}

/** "Incoming webhook · added by Asha" (MSG-D, D1574): a webhook's message, whatever name it posted under. */
export const webhookByline = (author: MessageAuthor) => `Incoming webhook${author.addedBy ? ` · added by ${author.addedBy.name}` : ""}`;

/** A webhook's picture: its `icon_emoji` (a catalog shortcode, resolved like a reaction) or the hook icon. */
function WebhookAvatar({ emoji }: { emoji: string | null }) {
  const catalog = useEmojiCatalog(Boolean(emoji && needsCatalog(emoji)));
  const glyph = emoji ? reactionGlyphOf(emoji, catalog) : null;
  return <span className={`msg-avatar msg-webhook-avatar${glyph ? " has-emoji" : ""}`} aria-hidden="true">{glyph ?? <Webhook />}</span>;
}

function Author({ message }: { message: MessageView }) {
  const author = message.author;
  // A webhook (D1574): its name with the BOT badge always (a `username` override never hides it), and who added it.
  const hook = author?.kind === "webhook" ? webhookByline(author) : null;
  // An agent's reply (D1586): its name, the AI badge (server-derived, T802) and who ran it (their own line on a phone, as "added by").
  if (author?.kind === "agent") return <>
    <span className="msg-author">{author.name}</span>
    <span className="msg-ai-badge" title="An AI agent's answer">AI</span>
    {author.runBy && <span className="msg-via msg-hook-by msg-agent-by">{`run by ${author.runBy.name}`}</span>}
  </>;
  return <>
    <span className="msg-author" title={hook ?? undefined}>{author?.name ?? "Unknown"}</span>
    {author?.kind === "integration" && <span className="msg-bot-badge" title="An integration posting through its API key">BOT</span>}
    {hook && <span className="msg-bot-badge" title={hook}>BOT</span>}
    {hook && author?.addedBy && <span className="msg-via msg-hook-by">{`added by ${author.addedBy.name}`}</span>}
    {message.via && <span className="msg-via" title={`Posted through the API key “${message.via}”`}>via {message.via}</span>}
  </>;
}

/** An edit the server refused (429 RATE_LIMITED, offline): the editor opens again with the words typed. */
const editDrafts = new Map<string, { markdown: string; error: string | null; removeFileIds?: string[] }>();
/** The editor reopens with these words and, inline under them, why the save failed (no toast over the composer). */
export const keepEditDraft = (messageId: string, markdown: string, error: string | null = null, removeFileIds: string[] = []) => { editDrafts.set(messageId, { markdown, error, removeFileIds }); };
/** The edit box takes the kept words once, as it opens. */
export const takeEditDraft = (messageId: string) => {
  const draft = editDrafts.get(messageId) ?? null;
  editDrafts.delete(messageId);
  return draft;
};
/** Tests (and a different person on the tab): no edit drafts. */
export const forgetEditDrafts = () => editDrafts.clear();

/** Fits a textarea to its content up to `max` (`border` adds the element's own border, which scrollHeight leaves out). */
export function grow(element: HTMLTextAreaElement, max = 320, border = 2) {
  element.style.height = "auto";
  element.style.height = `${Math.min(element.scrollHeight + border, max)}px`;
}

function ThreadSummary({ message }: { message: MessageView }) {
  const actions = useRowActions();
  // MSG-E (D1586): the agent answering in this thread (from frames and the thread's pages): its avatar first, and "… is thinking…" while it runs.
  const agent = useMessagesState(actions.store, (state) => state.agentThreads?.[message.id] ?? null);
  if (message.replyCount <= 0 || actions.inThread) return null;
  // MSG-E fixes (B4): agents among the repliers (server, kept after a reload) and while ANY run is under way, "… is thinking…".
  const tiles = summaryTiles(message.replyUsers, agent);
  const thinking = thinkingName(agent, message);
  const unread = message.threadUnread ?? 0;
  return <button type="button" className={`msg-thread-summary${unread > 0 ? " msg-thread-unread" : ""}`} onClick={() => actions.onOpenThread(message)}
    aria-label={`${repliesLabel(message.replyCount)}${unread > 0 ? `, ${unread} new` : ""}. Open thread`}>
    <span className="msg-thread-avatars" aria-hidden="true">
      {tiles.map((user) => user.kind === "agent"
        ? <AgentAvatar key={`agent:${user.id}:${user.name}`} icon={user.icon ?? null} color={user.color ?? null} className="msg-avatar msg-avatar-xs" />
        : <Avatar key={user.id} name={user.name} url={user.avatarUrl} integration={user.kind === "integration"} className="msg-avatar msg-avatar-xs" />)}
    </span>
    <span className="msg-thread-count">{repliesLabel(message.replyCount)}</span>
    {unread > 0 && <span className="msg-thread-new" aria-hidden="true">{unread > 99 ? "99+" : unread} new</span>}
    {thinking ? <span className="msg-thread-last msg-thread-thinking">{thinking} is thinking…</span> : <span className="msg-thread-last">{lastReplyLabel(message.lastReplyAt)}</span>}
  </button>;
}

/** MSG-E fixes (B1): an agent's reply still "Thinking…", or one that failed (nothing to pin, forward or link to). */
export const unfinishedAgent = (message: Pick<MessageView, "agent">) => Boolean(message.agent && message.agent.state !== "done");

/**
 * MSG-E fixes (B5): after Cancel the "Thinking…" row is gone (its button with it): focus goes to the
 * composer of the place you were in (the thread's, else the conversation's), never to the page.
 */
export function focusComposerAfterCancel(inThread: boolean) {
  if (typeof document === "undefined") return;
  // After the row has gone (the next task): focus left on nothing, or on the removed button, moves to the composer.
  window.setTimeout(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const box = document.querySelector<HTMLTextAreaElement>(inThread ? ".msg-thread-pane .msg-composer-input" : '.msg-channel-pane[data-active="true"] .msg-composer-input');
    box?.focus({ preventScroll: true });
  }, 0);
}

/** Whether the message's thread can be followed from its menu (a top-level person's message, D1540). */
export const followable = (message: MessageView) => message.kind === "user" && !message.deleted && message.threadRootId === null && message.following !== null && message.following !== undefined;

function Toolbar({ message, own, onReactOpen, reactRef, onPin }: { message: MessageView; own: boolean; onReactOpen: () => void; reactRef: React.RefObject<HTMLButtonElement | null>; onPin: (on: boolean) => void }) {
  const actions = useRowActions();
  const items = [
    ...(followable(message) && !actions.inThread ? [message.following
      ? { id: "unfollow", label: "Unfollow thread", icon: BellOff, onSelect: () => actions.onFollow(message, false) }
      : { id: "follow", label: "Follow thread", icon: Bell, onSelect: () => actions.onFollow(message, true) }] : []),
    ...(actions.onForward && !unfinishedAgent(message) ? [{ id: "forward", label: "Forward message…", icon: Forward, onSelect: () => actions.onForward!(message) }] : []),
    // MSG-E fixes (B1): an agent's row is pinned, forwarded or linked only once its answer is there (unpinning always works).
    ...(actions.canPin && actions.onPin && (message.pinned || !unfinishedAgent(message)) ? [message.pinned
      ? { id: "unpin", label: "Unpin from conversation", icon: PinOff, onSelect: () => onPin(false) }
      : { id: "pin", label: "Pin to conversation", icon: Pin, onSelect: () => onPin(true) }] : []),
    ...(!unfinishedAgent(message) ? [{ id: "link", label: "Copy link", icon: Link, onSelect: () => actions.onCopyLink(message) }] : []),
    { id: "text", label: "Copy text", icon: Copy, onSelect: () => actions.onCopyText(message) },
    ...((actions.canMarkUnread ?? actions.canPost) && !actions.inThread ? [{ id: "unread", label: "Mark unread", icon: CircleDot, onSelect: () => actions.onMarkUnread(message) }] : []),
    ...(((own || runnerOf(message) === actions.me) && actions.canPost) || actions.canManage ? [{ id: "delete", label: "Delete message…", icon: Trash2, danger: true, onSelect: () => actions.onDelete(message) }] : [])
  ];
  return <div className="msg-toolbar" role="toolbar" aria-label="Message actions">
    {actions.canPost && <button ref={reactRef} type="button" className="msg-tool" aria-label="Add reaction" title="Add reaction" aria-haspopup="dialog" onClick={onReactOpen} onPointerEnter={() => warmOn("react")} onFocus={() => warmOn("react")}><SmilePlus /></button>}
    {actions.canPost && !actions.inThread && <button type="button" className="msg-tool" aria-label="Reply in thread" title="Reply in thread" onClick={() => actions.onOpenThread(message)}><MessageSquareText /></button>}
    {own && actions.canPost && !message.blocks && <button type="button" className="msg-tool" aria-label="Edit message" title="Edit" onFocus={() => warmOn("row")} onClick={() => actions.onStartEdit(message)}><Pencil /></button>}
    <MoreMenu label="More message actions" items={items} className="msg-tool-menu" />
  </div>;
}

type MessageRowProps = { message: MessageView; compact: boolean; editing: boolean; picking: boolean; flash: boolean; focusable: boolean; rowKey: string };

/** How long a reaction's inline error stays (a cap reached, a refused emoji). */
const REACT_ERROR_MS = 6000;

/** The phone's sheets ask the row showing a message to react, or to say why it could not (detail: `{ id, key?, error?, inThread }`). */
export const ROW_REACT_EVENT = "msg:react";
/** A short note under a message (detail: `{ id, inThread, text, href? }`: a forward sent), or a pin from the phone sheet (`{ id, inThread, pin }`). */
export const ROW_NOTE_EVENT = "msg:row-note";
const ROW_NOTE_MS = 8000;

/** A message (or a tombstone). */
export const MessageRow = memo(function MessageRow({ message, compact, editing, picking, flash, focusable, rowKey }: MessageRowProps) {
  const actions = useRowActions();
  const rowRef = useRef<HTMLLIElement>(null);
  const reactRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const own = message.author?.id === actions.me && message.kind === "user";
  const longPress = useLongPress(() => actions.onActionSheet(message, true),!message.deleted && !editing);
  const showCompact = compact && !editing;
  const time = <time dateTime={message.createdAt} title={fullTimeLabel(message.createdAt)}>{timeLabel(message.createdAt)}</time>;
  const integration = message.author?.kind === "integration";
  const host = useCardHost(message, actions.cardBlocked ?? null, actions.confirm);
  // Which button opened the picker (the toolbar's, or the reactions row's +), and whether "More" swapped it for the full picker.
  const [pickFrom, setPickFrom] = useState<"toolbar" | "row">("toolbar");
  const [full, setFull] = useState(false);
  const [reactError, setReactError] = useState<string | null>(null);
  const [reactWaiting, setReactWaiting] = useState(false);
  useEffect(() => { if (!picking) setFull(false); }, [picking]);
  useEffect(() => {
    if (!reactError) return undefined;
    const timer = window.setTimeout(() => setReactError(null), REACT_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [reactError]);
  const notice = useMessagesState(actions.store, (state) => own ? state.notices?.[message.id] ?? null : null);
  // MSG-E fixes (B5): you cancelled the answer this message asked for (this session only).
  const cancelNote = useMessagesState(actions.store, (state) => state.cancelNotes?.[message.id] ?? null);
  const react = (key: string) => {
    setReactError(null);
    if (reactionCapReached(message.reactions, key)) { setReactError("A message can have at most 20 different emoji."); return; }
    actions.onReact(message, key).catch((reason: unknown) => setReactError(failureText(reason, "Could not update the reaction")));
  };
  // The phone's action sheet and its full picker react through the row (MSG-B review): the same cap
  // check, and a refusal said inline under the message, not in a toast.
  const reactLatest = useRef(react);
  reactLatest.current = react;
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; key?: string; error?: string; waiting?: boolean; inThread: boolean }>).detail;
      if (detail.id !== message.id || detail.inThread !== actions.inThread) return;
      if (detail.key) { setReactWaiting(false); reactLatest.current(detail.key); }
      else if (detail.error) { setReactWaiting(false); setReactError(detail.error); }
      else if (detail.waiting !== undefined) setReactWaiting(detail.waiting);
    };
    window.addEventListener(ROW_REACT_EVENT, listener);
    return () => window.removeEventListener(ROW_REACT_EVENT, listener);
  }, [message.id, actions.inThread]);
  const pickerAnchor = pickFrom === "row" ? addRef : reactRef;
  const choices = REACTIONS.map((reaction) => ({ key: reaction.key, glyph: reaction.glyph, label: reaction.label, pressed: message.reactions.some((item) => item.emoji === reaction.key && item.reacted) }));
  const files = message.files ?? [];
  const previews = safePreviews(message.previews);
  const shown = message.deleted
    ? <p className="msg-tombstone">This message was deleted.</p>
    : <>
        {message.blocks?.length && hasKnownBlock(message.blocks) ? <BlockCard blocks={message.blocks} context={actions.context} host={host} choiceId={message.id} updatedAt={message.updatedAt ?? null} />
          // A card made only of block types this client does not know (a newer schema): its text, as plain text (A9).
          : message.blocks?.length ? <div className="msg-body"><p className="msg-card-fallback">{message.text}</p></div>
            // A files-only message (or a forward without a comment) has no text to draw.
            // MSG-E (D1586): an agent's reply until its answer: "Thinking…" (64 px reserved), or why it ended.
            : message.agent && message.agent.state !== "done" ? <AgentState message={message} onCancel={() => actions.store.cancelAgent(message.id).then(() => focusComposerAfterCancel(actions.inThread))} />
            : message.markdown || (!files.length && !message.forward) ? <div className="msg-body"><MessageMarkdown markdown={message.markdown} mentions={message.mentions ?? NO_MENTIONS} channelId={message.channelId} me={actions.me} context={actions.context} /></div> : null}
        {message.forward ? <ForwardCard message={message} /> : <MessageFiles files={files} caption={`${message.author?.name ?? "Someone"} · ${fullTimeLabel(message.createdAt)}`} />}
        {message.editedAt && <span className="msg-edited" title={`Edited ${fullTimeLabel(message.editedAt)}`}>(edited)</span>}
        {(message.droppedParts ?? 0) > 0 && <p className="msg-dropped">{droppedText(message.droppedParts)}</p>}
        {previews.length > 0 && <PreviewCards previews={previews} onOpen={actions.context.onNookLink} />}
      </>;
  const body = editing && !message.deleted ? <Suspense fallback={shown}><EditBox message={message} /></Suspense> : shown;
  const mentionsMe = Boolean(message.mentions?.me) && !message.deleted && !own;
  // Pinned (D1555): a marker that never changes the row's height (layout shift 0 when a pin arrives live):
  // in the name line of a full row, in the gutter of a compact one; and a quiet tint on the row.
  const pinnedBy = message.pinned && !message.deleted ? `Pinned by ${message.pinned.by?.id === actions.me ? "you" : message.pinned.by?.name ?? "someone"}` : null;
  // Pin and unpin from the toolbar or the phone sheet: a refusal (100 pins) is said under the message.
  const pin = (on: boolean) => {
    setReactError(null);
    actions.onPin?.(message, on).catch((reason: unknown) => setReactError(failureText(reason, on ? "Could not pin the message" : "Could not unpin the message")));
  };
  const pinLatest = useRef(pin);
  pinLatest.current = pin;
  // Notes the row shows for a moment (a forward sent: "Forwarded to #design · View"; a reaction waiting for the emoji set).
  const [note, setNote] = useState<{ text: string; href?: string } | null>(null);
  useEffect(() => {
    if (!note) return undefined;
    const timer = window.setTimeout(() => setNote(null), ROW_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; inThread: boolean; text?: string; href?: string; pin?: boolean }>).detail;
      if (detail.id !== message.id || detail.inThread !== actions.inThread) return;
      if (detail.pin !== undefined) pinLatest.current(detail.pin);
      else if (detail.text) setNote({ text: detail.text, href: detail.href });
    };
    window.addEventListener(ROW_NOTE_EVENT, listener);
    return () => window.removeEventListener(ROW_NOTE_EVENT, listener);
  }, [message.id, actions.inThread]);
  return <li ref={rowRef} className={`msg-row${showCompact ? " msg-compact" : ""}${message.deleted ? " msg-deleted" : ""}${editing ? " msg-editing" : ""}${flash ? " msg-flash" : ""}${picking ? " msg-picking" : ""}${mentionsMe ? " msg-mentions-me" : ""}${pinnedBy ? " msg-pinned" : ""}`}
    data-key={rowKey} data-anchor="1" data-message-id={message.id} tabIndex={focusable ? 0 : -1}
    aria-label={message.deleted ? "Deleted message" : `${message.author?.name ?? "Unknown"}${message.author?.kind === "webhook" ? ` (${webhookByline(message.author)})` : message.author?.kind === "agent" ? ` (AI agent${message.author.runBy ? `, run by ${message.author.runBy.name}` : ""})` : ""}, ${timeLabel(message.createdAt)}${mentionsMe ? ", mentions you" : ""}`}
    onContextMenu={(event) => { if (isTouchDevice() && !message.deleted) { event.preventDefault(); actions.onActionSheet(message); } }}
    onPointerEnter={() => warmOn("row")} {...longPress}>
    <div className="msg-gutter">
      {showCompact && pinnedBy && <span className="msg-pin-gutter" title={pinnedBy} role="img" aria-label={pinnedBy}><Pin aria-hidden="true" /></span>}
      {showCompact ? <span className="msg-hover-time">{time}</span>
        : message.author?.kind === "webhook" ? <WebhookAvatar emoji={message.author.emoji ?? null} />
          : message.author?.kind === "agent" ? <AgentAvatar icon={message.author.icon} color={message.author.color} /> : <Avatar name={message.author?.name ?? "?"} url={message.author?.avatarUrl} integration={integration} className="msg-avatar" />}
    </div>
    <div className="msg-main">
      {!showCompact && <div className="msg-meta">
        <Author message={message} />
        <span className="msg-time">{time}</span>
        {pinnedBy && <span className="msg-pin-marker"><Pin aria-hidden="true" /><span>{pinnedBy}</span></span>}
        {!message.deleted && <button type="button" className="msg-row-more" aria-label="Message actions" onClick={() => actions.onActionSheet(message)}><MoreHorizontal /></button>}
      </div>}
      {message.threadRootId && message.broadcast && !actions.inThread && <p className="msg-broadcast-note">
        <button type="button" className="msg-broadcast-link" onClick={() => actions.onOpenThread(message)}>Replied to a thread</button>
      </p>}
      {body}
      {!message.deleted && message.reactions.length > 0 && <MessageReactions reactions={message.reactions} readOnly={!actions.canPost} addRef={addRef}
        onToggle={react} onAdd={() => { setPickFrom("row"); actions.onPicking(picking && pickFrom === "row" ? null : message.id); }} picking={picking && pickFrom === "row"} />}
      {reactError && <p className="msg-react-error" role="alert"><CircleAlert aria-hidden="true" /><span>{reactError}</span></p>}
      {reactWaiting && <p className="msg-row-note" role="status"><LoaderCircle className="msg-spin" aria-hidden="true" /><span>Adding the reaction…</span></p>}
      {note && <p className="msg-row-note" role="status"><CornerUpRight aria-hidden="true" /><span>{note.text}</span>{note.href && <button type="button" className="msg-broadcast-link" onClick={() => actions.onOpenHref?.(note.href!)}>View</button>}</p>}
      {notice && !message.deleted && <Suspense fallback={null}><PostNoticeBar message={message} notice={notice} agentLine={notice.agent ? <Suspense fallback={null}><AgentRefusal code={notice.agent} window={notice.agentWindow ?? null} retryAfterS={notice.agentRetryAfterS ?? null} /></Suspense> : null} /></Suspense>}
      {cancelNote && !message.deleted && <p className="msg-row-note msg-cancel-note" role="status"><CircleSlash aria-hidden="true" /><span>{cancelNote}</span></p>}
      <ThreadSummary message={message} />
    </div>
    {/* B6: no hover toolbar on touch (a long press or ⋯ opens the action sheet with the same actions). */}
    {!message.deleted && !editing && !isTouchDevice() && <Toolbar message={message} own={own} reactRef={reactRef} onPin={pin} onReactOpen={() => { setPickFrom("toolbar"); actions.onPicking(picking && pickFrom === "toolbar" ? null : message.id); }} />}
    {picking && !full && <ReactionPicker choices={choices} anchorRef={pickerAnchor} containerRef={rowRef} onPick={react} onClose={() => actions.onPicking(null)}
      more={{ label: "More emoji…", onSelect: () => { preloadEmojiPicker(); setFull(true); } }} />}
    {picking && full && <Suspense fallback={emojiLoading(false)}><FullReactionPicker anchorRef={pickerAnchor} containerRef={rowRef} onPick={react} onFail={setReactError} onWaiting={setReactWaiting} onClose={() => { actions.onPicking(null); pickerAnchor.current?.focus({ preventScroll: true }); }} /></Suspense>}
  </li>;
});

/**
 * A picked glyph's reaction key, at once when the emoji set is loaded; a pick made before it finished
 * loading (a recent from the quick row) waits for it and then reacts (MSG-B review), and a set that
 * cannot load says so where the reaction would show.
 */
export function reactionKeyWhenReady(glyph: string, onPick: (key: string) => void, onFail?: (text: string) => void, onWaiting?: (waiting: boolean) => void) {
  const catalog = emojiCatalogIfLoaded();
  if (catalog) { const key = reactionKeyForGlyph(glyph, catalog); if (key) onPick(key); return; }
  // A pick before the set loaded: the row says it is on its way, and the reaction lands after.
  onWaiting?.(true);
  void loadEmojiCatalog().then((loaded) => { onWaiting?.(false); const key = reactionKeyForGlyph(glyph, loaded); if (key) onPick(key); }, () => { onWaiting?.(false); onFail?.(EMOJI_LOAD_FAILED); });
}

/** An optimistic send: "Sending…" after a moment, or "Not sent" with Retry and Delete (an alert). */
export const PendingRow = memo(function PendingRow({ pending, compact, rowKey }: { pending: PendingMessage; compact: boolean; rowKey: string }) {
  const actions = useRowActions();
  const failed = pending.status === "failed";
  useLayoutEffect(() => { echoPainted(pending.clientId); }, [pending.clientId]);
  return <li className={`msg-row msg-pending${compact && !failed ? " msg-compact" : ""}${failed ? " msg-failed" : ""}`} data-key={rowKey} data-anchor="1" tabIndex={-1} aria-label={failed ? "Message not sent" : "Sending message"}>
    <div className="msg-gutter">
      {compact && !failed ? <span className="msg-hover-time"><time dateTime={pending.createdAt}>{timeLabel(pending.createdAt)}</time></span>
        : <Avatar name={pending.author.name} url={pending.author.avatarUrl} className="msg-avatar" />}
    </div>
    <div className="msg-main">
      {!(compact && !failed) && <div className="msg-meta"><span className="msg-author">{pending.author.name}</span><span className="msg-time"><time dateTime={pending.createdAt}>{timeLabel(pending.createdAt)}</time></span></div>}
      {(pending.markdown || !pending.files?.length) && <div className="msg-body"><MessageMarkdown markdown={pending.markdown} mentions={null} channelId={pending.channelId} me={actions.me} context={actions.context} /></div>}
      {pending.files?.length ? <MessageFiles files={pending.files} pending /> : null}
      {failed && pending.confirmName ? <div className="msg-failed-bar msg-confirm-bar" role="alert">
        <span className="msg-failed-text"><CircleAlert aria-hidden="true" /><span>People who can read this conversation will be able to open “{pending.confirmName}”. It stays in its folder in Files.</span></span>
        <span className="msg-failed-actions">
          <button type="button" className="msg-button msg-button-primary" onClick={() => actions.onConfirmSend?.(pending.clientId)}>Share and send</button>
          <button type="button" className="msg-button" onClick={() => actions.onDiscard(pending.clientId)}><X aria-hidden="true" />Delete</button>
        </span>
      </div> : failed ? <div className="msg-failed-bar" role="alert">
        <span className="msg-failed-text"><CircleAlert aria-hidden="true" /><span>Not sent{pending.error && pending.error !== "Not sent" ? `: ${pending.error}` : "."}{pending.retryable ? " It goes again when the connection is back." : ""}</span></span>
        <span className="msg-failed-actions">
          <button type="button" className="msg-button" onClick={() => actions.onRetry(pending.clientId)}><RotateCcw aria-hidden="true" />Retry</button>
          <button type="button" className="msg-button" onClick={() => actions.onDiscard(pending.clientId)}><X aria-hidden="true" />Delete</button>
        </span>
      </div> : <span className="msg-sending" aria-hidden="true">Sending…</span>}
    </div>
  </li>;
});

/** A run of system messages (joined, left, added…) as one quiet row; long runs fold. */
export const SystemRow = memo(function SystemRow({ messages, rowKey }: { messages: MessageView[]; rowKey: string }) {
  const actions = useContext(RowActionsContext);
  const [open, setOpen] = useState(false);
  const FOLD = 3;
  const shown = open || messages.length <= FOLD + 1 ? messages : messages.slice(0, FOLD);
  return <li className="msg-system" data-key={rowKey} data-anchor="1" tabIndex={-1}>
    <ul>
      {shown.map((message) => <li key={message.id} data-message-id={message.id}>
        <span className="msg-system-text">{message.system?.type === "pinned" && actions?.onOpenPins
          ? <>{systemText(message.system).replace(/ a message\.$/, "")} <button type="button" className="msg-broadcast-link" onClick={actions.onOpenPins}>a message</button>.</>
          : systemText(message.system)}</span>
        <time className="msg-system-time" dateTime={message.createdAt} title={fullTimeLabel(message.createdAt)}>{timeLabel(message.createdAt)}</time>
      </li>)}
    </ul>
    {shown.length < messages.length && <button type="button" className="msg-system-more" onClick={() => setOpen(true)}>Show {messages.length - shown.length} more</button>}
  </li>;
});

/**
 * A forwarded message (D1554): the forwarder's comment is the row's own body (above); this is the
 * inset card with where it came from, the original author and time, its text or card, the files that
 * travelled (this message's own) and those that did not ("File not shared"), and "View original" only
 * when the reader may open the source now.
 */
function ForwardCard({ message }: { message: MessageView }) {
  const actions = useRowActions();
  const forward = message.forward!;
  const files: MessageFile[] = message.files ?? [];
  return <div className="msg-forward" role="group" aria-label={forwardSourceLabel(forward.source)}>
    <p className="msg-forward-source"><CornerUpRight aria-hidden="true" /><span>{forwardSourceLabel(forward.source)}</span></p>
    <div className="msg-forward-meta">
      <span className="msg-author">{forward.author.name}</span>
      {forward.author.kind === "integration" && <span className="msg-bot-badge">BOT</span>}
      {forward.author.kind === "agent" && <><span className="msg-ai-badge">AI</span>{forward.author.runBy && <span className="msg-via">run by {forward.author.runBy}</span>}</>}
      <span className="msg-time"><time dateTime={forward.createdAt} title={fullTimeLabel(forward.createdAt)}>{timeLabel(forward.createdAt)}</time></span>
    </div>
    {forward.blocks?.length && hasKnownBlock(forward.blocks) ? <BlockCard blocks={forward.blocks} context={actions.context} />
      : forward.blocks?.length ? <div className="msg-body"><p className="msg-card-fallback">{forward.text}</p></div>
        : forward.markdown ? <div className="msg-body"><MessageMarkdown markdown={forward.markdown} mentions={forward.mentions ?? NO_MENTIONS} channelId={message.channelId} me={actions.me} context={actions.context} /></div> : null}
    <MessageFiles files={files} />
    <NotSharedFiles files={forward.files ?? []} />
    {forward.source.href && <button type="button" className="msg-broadcast-link msg-forward-view" onClick={() => actions.onOpenHref?.(forward.source.href!)}>View original</button>}
  </div>;
}
