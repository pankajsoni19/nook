import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, CircleAlert, CornerDownRight, Pin, PinOff, X } from "lucide-react";
import type { ChannelView, MessageView } from "../../shared/messages";
import type { RenderContext } from "../chat/markdown/render";
import { AuthorAvatar, AuthorMarks } from "./authorParts";
import { EmptyState } from "../ui/EmptyState";
import { failureText } from "./api";
import { MessageFiles } from "./MessageFiles";
import { MessageMarkdown } from "./MessageText";
import { NO_MENTIONS } from "../ui/mentions/mentionTokensModel";
import type { MessagesStore } from "./store";
import type { PinEntry } from "./storeModel";
import { fullTimeLabel, hasKnownBlock } from "./timelineModel";
import { BlockCard, useCardHost, type CardConfirm } from "./cardHost";
import { cardBlockedReason } from "./cardActionsModel";
import { pinClamp, whenLabel } from "./viewsPageModel";
import { useViewScroll } from "./viewScroll";

/**
 * The Pins panel (docs/plan/MESSAGES.md §8.3, D1555): a conversation's pinned messages, newest pin
 * first, each with "Jump to message" and (when you may) Unpin; an empty state. It takes the thread
 * pane's place on a computer (the same layout ladder, D1535) and is a full pane at 390 with Back; it is
 * a route (`…/pins`), so Back and Forward reach it. It stays live: a pin or unpin anywhere
 * (`message.updated`) changes the list (storeModel `trackPin`).
 */
export function PinsPane({ store, pins, channel, me, context, active, onClose, onJump, confirm }: {
  store: MessagesStore;
  /** The conversation's pins from the store (read by the host: this pane loads outside the Messages chunk and imports none of its state). */
  pins: PinEntry[] | null;
  channel: ChannelView;
  me: string;
  context: RenderContext;
  active: boolean;
  onClose: () => void;
  onJump: (messageId: string) => void;
  /** MSG-D: a card button that asks first (cards here work as in the timeline). */
  confirm?: CardConfirm;
}) {
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [rowError, setRowError] = useState<{ id: string; text: string } | null>(null);
  const blocked = cardBlockedReason({ archived: Boolean(channel.archivedAt), member: channel.you.role !== null, canPost: channel.you.canPost });
  useEffect(() => {
    if (!active) return;
    setError(null);
    store.loadPins(channel.id).catch((reason) => setError(failureText(reason, "Could not load the pinned messages")));
  }, [store, channel.id, attempt, active]);
  // Escape closes the panel (not inside a dialog or a field that handles it).
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".file-dialog")) return;
      if ((event.target as HTMLElement | null)?.closest("textarea, input")) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const where = channel.kind === "dm" || channel.kind === "group_dm" ? "this conversation" : `#${channel.name}`;
  // MSG-K (D1623): Back or Forward to the pins finds them where they were left.
  const scroll = useViewScroll<HTMLDivElement>(`pins:${channel.id}`, pins !== null || Boolean(error));
  return <aside className="msg-thread-pane msg-pins-pane" aria-label="Pinned messages">
    <header className="msg-thread-header">
      <button type="button" className="msg-icon-button msg-back msg-thread-back" aria-label={`Back to ${where}`} onClick={onClose}><ChevronLeft /></button>
      <div className="msg-thread-title"><h2>Pinned</h2><span>{pins ? `${pins.length} in ${where}` : where}</span></div>
      <button type="button" className="msg-icon-button msg-thread-close" aria-label="Close pinned messages" title="Close (Escape)" onClick={onClose}><X /></button>
    </header>
    <div className="msg-pins-scroll" {...scroll}>
      {error && !pins ? <div className="msg-state msg-thread-state"><EmptyState compact icon={CircleAlert} title="Pinned messages could not load" action={{ label: "Retry", onClick: () => setAttempt((value) => value + 1) }}>{error}</EmptyState></div>
        : !pins ? <p className="msg-muted msg-pins-loading" role="status">Loading…</p>
          : !pins.length ? <div className="msg-state msg-thread-state"><EmptyState compact icon={Pin} title="No pinned messages yet">
            {channel.you.canPin ? "Pin an important message from its ⋯ menu to keep it here for everyone." : "Messages pinned here show up in this list."}
          </EmptyState></div>
            : <ul className="msg-pin-list">
              {pins.map((entry) => {
                const message = entry.message;
                return <li key={message.id} className="msg-pin">
                  <div className="msg-pin-head">
                    {/* MSG-E fixes (B1): the author as the views show them (an agent's tile, AI and "run by"; BOT). */}
                    <AuthorAvatar author={message.author} small />
                    <span className="msg-author">{message.author?.name ?? "Unknown"}</span>
                    <AuthorMarks author={message.author} />
                    <span className="msg-time"><time dateTime={message.createdAt} title={fullTimeLabel(message.createdAt)}>{whenLabel(message.createdAt)}</time></span>
                  </div>
                  <div className="msg-pin-body">
                    {message.blocks?.length && hasKnownBlock(message.blocks) ? <PinCard message={message} context={context} blocked={blocked} confirm={confirm} />
                      : message.blocks?.length ? <p className="msg-card-fallback">{message.text}</p>
                      : message.markdown ? <PinText message={message} me={me} context={context} />
                        : message.forward ? <p className="msg-muted">Forwarded message</p> : null}
                    {(message.files?.length ?? 0) > 0 && <MessageFiles files={message.files} />}
                  </div>
                  <p className="msg-pin-by"><Pin aria-hidden="true" /><span>Pinned by {entry.pinnedBy?.id === me ? "you" : entry.pinnedBy?.name ?? "someone"} · {whenLabel(entry.pinnedAt)}</span></p>
                  {rowError?.id === message.id && <p className="msg-inline-error" role="alert">{rowError.text}</p>}
                  <div className="msg-pin-actions">
                    <button type="button" className="msg-button" onClick={() => onJump(message.id)}><CornerDownRight aria-hidden="true" />Jump to message</button>
                    {channel.you.canPin && <button type="button" className="msg-button" onClick={() => {
                      setRowError(null);
                      store.pin(message, false).catch((reason) => setRowError({ id: message.id, text: failureText(reason, "Could not unpin") }));
                    }}><PinOff aria-hidden="true" />Unpin</button>}
                  </div>
                </li>;
              })}
            </ul>}
    </div>
  </aside>;
}

/**
 * MSG-F: a pinned message's text, clamped at 9em. A long one ends in a fade over its last line with
 * "Show more", which opens it in place ("Show less" closes it); while clamped, the buttons inside it (a
 * code block's Copy) are hidden, so no control is ever cut through. A short one shows neither.
 */
function PinText({ message, me, context }: { message: MessageView; me: string; context: RenderContext }) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const id = useId();
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || expanded) return undefined;
    const measure = () => setLong(pinClamp({ scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }, false, false).long);
    measure();
    // Images and fonts arriving later can make it long.
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [expanded, message.markdown]);
  const { clamped } = pinClamp(null, expanded, long);
  return <>
    <div ref={ref} id={id} className={`msg-body msg-pin-text${clamped ? " msg-pin-clamped" : ""}${expanded ? " msg-pin-open" : ""}`}>
      <MessageMarkdown markdown={message.markdown} mentions={message.mentions ?? NO_MENTIONS} channelId={message.channelId} me={me} context={context} />
    </div>
    {long && <button type="button" className="msg-broadcast-link msg-pin-more" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded((value) => !value)}>{expanded ? "Show less" : "Show more"}</button>}
  </>;
}

/** A pinned card: its buttons work here as in the timeline (MSG-D). */
function PinCard({ message, context, blocked, confirm }: { message: MessageView; context: RenderContext; blocked: string | null; confirm?: CardConfirm }) {
  const host = useCardHost(message, blocked, confirm);
  return <BlockCard blocks={message.blocks!} context={context} host={host} />;
}
