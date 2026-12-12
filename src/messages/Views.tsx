import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AtSign, ChevronLeft, CircleAlert, CircleHelp, Hash, Lock, MessagesSquare, RotateCcw, Search, SearchX, SendHorizontal, X } from "lucide-react";
import { agentErrorText, hitPlace, isDmKind, type ChannelBrief, type ChannelSummary, type FollowedThread, type MentionHit, type MessageAuthor, type MessageView, type SearchHit } from "../../shared/messages";
import type { RenderContext } from "../chat/markdown/render";
import { EmptyState } from "../ui/EmptyState";
import { Select } from "../ui/Select";
import { dmCandidates, errorCode, errorStatus, failureText, loadMentions, loadThreads, retryAfterSeconds, searchMessages, searchSuggest } from "./api";
import { applySuggestion, localSuggestions, nameFilters, OPERATORS, operatorProblems, operatorsOnly, personOperator, plainWords, rankSuggestions, readOperator, setOperator, suggestKeyAction, tokenAt, type Suggestion } from "./searchOperatorsModel";
import { DmAvatar } from "./ChannelList";
import { fileKindOf, mimeOfPreviewKind } from "../../shared/fileKinds";
import { FileKindIcon } from "../ui/FileKindIcon";
import { conversationTitle } from "./dmModel";
import { MessageMarkdown } from "./MessageText";
import { displayMentions, NO_MENTIONS, plainMentions } from "../ui/mentions/mentionTokensModel";
import { channelSegment, formatSearchQuery, type SearchQuery } from "./routeModel";
import { fullTimeLabel, hasKnownBlock, repliesLabel } from "./timelineModel";
import { BlockCard, useCardHost, type CardConfirm } from "./cardHost";
import { viewCardBlocked } from "./cardActionsModel";
import { appendPage, briefFiles, moreFilesText, cardReplies, cardUnread, conversationOptions, fresherCopy, highlightParts, pagingStep, quickReplyKey, quickReplyOpen, searchProblem, whenLabel } from "./viewsPageModel";
import type { PendingMessage } from "./timelineModel";
import type { useComposerSuggest } from "./useComposerMentions";
import type { DraftScope } from "./composerModel";
import { AuthorAvatar, AuthorMarks } from "./authorParts";
import { useViewScroll } from "./viewScroll";
// MSG-E closing (the chunk budget): the Pins pane loads with these views, outside the Messages chunk.
export { PinsPane } from "./PinsPane";

/**
 * The module's own views (docs/plan/MESSAGES.md §7.5, §7.6; D1540, D1541): Threads (the threads you
 * follow, newest activity first, each a card with its conversation, the first message, the latest
 * replies and "N new"), Mentions (messages that mention you, newest first, each a link to it), and
 * Search (the words, a conversation and a person as filters, hits with snippet, author, conversation
 * and time). Each is a real route and, on a phone, a full pane with Back. Pages load as you scroll.
 */

export type ViewShared = {
  me: string;
  phone: boolean;
  context: RenderContext;
  channels: readonly ChannelSummary[];
  /** Opens a Messages path (a permalink, a thread) as a new history entry. */
  openHref: (href: string) => void;
  go: (path: string[], options?: { replace?: boolean; search?: string }) => void;
  onBack: () => void;
  onThreadsSeen?: (threads: FollowedThread[]) => void;
  /** MSG-D: a card button that asks first (cards in the Threads and Mentions views work as in the timeline). */
  confirm?: CardConfirm;
  /**
   * MSG-E (D1588): a hook giving the newest copy of a message a frame changed (a bot's card update, an
   * agent's answer), which replaces the view's own. Passed in, so this chunk imports nothing of the store.
   */
  useLive?: (messageId: string) => MessageView | null;
  /** MSG-E fixes (C): the replies frames brought to a thread since the view loaded (its live copies), for a Threads card. */
  useThreadLive?: (rootId: string) => MessageView[];
  /** MSG-F: quick reply on a Threads card (the store's send, retry and pending rows; the composer's @ and : lists). Passed in, as above. */
  quickReply?: QuickReplyHost;
};

export type QuickReplyHost = {
  useSuggest: typeof useComposerSuggest;
  /** The text as it is sent (mentions in their stored form; null when there is nothing to send). */
  prepare: (text: string, stored: (text: string) => string) => string | null;
  /** Sends a reply in the thread; its clientId. */
  send: (thread: FollowedThread, markdown: string) => string;
  /** MSG-I review (D1618): whether to send (the composer's `@channel` question for the thread's conversation); `texts` as typed and as sent; `true` at once when there is nothing to ask. */
  askChannel: (thread: FollowedThread, texts: string[], opener: HTMLElement | null) => true | Promise<boolean>;
  retry: (clientId: string) => void;
  discard: (clientId: string) => void;
  usePending: (rootId: string) => readonly PendingMessage[];
  /** M3 (D1604): the thread's draft, the one its thread box keeps (composerModel's readDraft / writeDraft for that thread). */
  draft: { read: (scope: DraftScope) => string; write: (scope: DraftScope, text: string) => void };
};

const noLive = () => null;
const noThreadLive = (): MessageView[] => [];



// ---------------------------------------------------------------- shared pieces

/** MSG-K (D1623): whether a paged view's first content is in, so its saved place can be applied. */
const pagedReady = (paged: { status: string; step: string }) => paged.status !== "loading" && paged.step !== "next";
/** MSG-L (D1625): the view's next page, so a saved place beyond the first page can be reached. */
const restorePaging = (paged: { nextCursor: string | null; error: string | null; more: boolean; loadMore: () => void }, shown = true) =>
  ({ hasNext: shown && !!paged.nextCursor && !paged.error, loading: paged.more, loadMore: paged.loadMore });

function ViewPane({ title, icon: Icon, shared, active, children, label, toolbar, scroll }: { title: string; icon: typeof Hash; shared: ViewShared; active: boolean; children: ReactNode; label: string; toolbar?: ReactNode; scroll: ReturnType<typeof useViewScroll<HTMLDivElement>> }) {
  return <section className="msg-channel-pane msg-view-pane" aria-label={label} data-active={active ? "true" : "false"}>
    <header className="msg-channel-header msg-view-header">
      {shared.phone && <button type="button" className="msg-icon-button msg-back" aria-label="All conversations" onClick={shared.onBack}><ChevronLeft /></button>}
      <div className="msg-channel-title"><h1><Icon aria-hidden="true" /><span>{title}</span></h1></div>
    </header>
    {toolbar}
    <div className="msg-view-scroll" {...scroll}>{children}</div>
  </section>;
}

/** A conversation's name in a list: `#name` (a lock for private), or a DM's people with their picture. */
export function ConversationLabel({ channel, me }: { channel: Pick<ChannelBrief, "kind" | "name" | "title" | "people">; me: string }) {
  if (isDmKind(channel.kind)) return <span className="msg-conv-label"><DmAvatar people={channel.people} me={me} /><span>{conversationTitle(channel, me)}</span></span>;
  const Icon = channel.kind === "private" ? Lock : Hash;
  return <span className="msg-conv-label"><Icon aria-hidden="true" /><span>{channel.name}</span></span>;
}

/** One message as the views show it: avatar, name, time, and its Markdown with chips (no toolbar). */
function BriefMessage({ message: loaded, shared, small = false, channel = null }: { message: MessageView; shared: ViewShared; small?: boolean; channel?: Pick<ChannelBrief, "id" | "kind"> | null }) {
  // MSG-E (D1588): a frame changed this message after the view loaded (a bot updated its card, an agent answered): the newer copy.
  const live = (shared.useLive ?? noLive)(loaded.id);
  // MSG-E fixes (B3): the newer of the two copies (a stale frame never overrides a fresher refetch).
  const message = fresherCopy(live, loaded);
  // MSG-D: a card shows with its buttons; where the conversation is known not to take clicks (archived,
  // left, never joined: not in your list) they are off with the reason, as in the timeline (review MSG-D B6).
  const blocked = viewCardBlocked(channel, shared.channels);
  const host = useCardHost(message, blocked, shared.confirm);
  const files = briefFiles(message);
  return <div className={`msg-brief${small ? " msg-brief-small" : ""}${message.mentions?.me && message.author?.id !== shared.me ? " msg-mentions-me" : ""}`}>
    <AuthorAvatar author={message.author} small={small} />
    <div className="msg-brief-main">
      <div className="msg-meta"><span className="msg-author">{message.author?.name ?? "Unknown"}</span><AuthorMarks author={message.author} /><span className="msg-time"><time dateTime={message.createdAt} title={fullTimeLabel(message.createdAt)}>{whenLabel(message.createdAt)}</time></span></div>
      {message.deleted ? <p className="msg-tombstone">This message was deleted.</p>
        : message.blocks?.length && hasKnownBlock(message.blocks) ? <BlockCard blocks={message.blocks} context={shared.context} host={host} choiceId={message.id} updatedAt={message.updatedAt ?? null} />
          : message.blocks?.length ? <div className="msg-body"><p className="msg-card-fallback">{message.text}</p></div>
          : message.agent && message.agent.state !== "done" ? <p className="msg-muted msg-brief-agent">{message.agent.state === "running" ? "Thinking…" : message.agent.state === "cancelled" ? "Cancelled." : `Couldn't answer: ${agentErrorText(message.agent.error, message.author?.runBy?.name, message.agent.owner)}`}</p>
          : files && !message.markdown.trim() ? null
          : <div className="msg-body"><MessageMarkdown markdown={message.markdown} mentions={message.mentions ?? NO_MENTIONS} channelId={message.channelId} me={shared.me} context={shared.context} /></div>}
      {/* MSG-J (T815): the files line comes with the row's own data (no later paint, no shift). */}
      {files && <FilesLine kind={files.kind} name={files.name} more={files.more} title={files.title} className="msg-brief-files" />}
      {message.editedAt && !message.deleted && <span className="msg-edited">(edited)</span>}
    </div>
  </div>;
}

type Paged<T> = { items: T[]; nextCursor: string | null; status: "loading" | "ready" | "error"; error: string | null; more: boolean; hops: number };

/**
 * A cursor-paged list: the first page on mount (and on `reload`), the next on demand; a failed page keeps
 * what is shown. A page may come back empty with more after it (the server bounds each search's cost,
 * B2): while nothing is shown and a cursor remains, the next page loads by itself, up to EMPTY_HOPS.
 */
function usePaged<T>(load: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>, key: (item: T) => string, reload: unknown, enabled = true) {
  const [state, setState] = useState<Paged<T>>({ items: [], nextCursor: null, status: "loading", error: null, more: false, hops: 0 });
  const generation = useRef(0);
  useEffect(() => {
    if (!enabled) return undefined;
    const mine = ++generation.current;
    setState((current) => ({ ...current, status: current.items.length ? current.status : "loading", error: null }));
    load(null).then((page) => { if (generation.current === mine) setState({ items: page.items, nextCursor: page.nextCursor, status: "ready", error: null, more: false, hops: 0 }); },
      (reason) => { if (generation.current === mine) setState((current) => ({ ...current, status: current.items.length ? "ready" : "error", error: failureText(reason, "Could not load") })); });
    return () => { generation.current += 1; };
  }, [reload, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  const loadMore = useCallback(() => {
    setState((current) => {
      if (!current.nextCursor || current.more) return current;
      const mine = generation.current;
      load(current.nextCursor).then((page) => { if (generation.current === mine) setState((now) => ({ ...now, items: appendPage(now.items, page.items, key), nextCursor: page.nextCursor, more: false, error: null, hops: now.items.length ? now.hops : now.hops + 1 })); },
        (reason) => { if (generation.current === mine) setState((now) => ({ ...now, more: false, error: failureText(reason, "Could not load more") })); });
      return { ...current, more: true };
    });
  }, [load, key]);
  const step = pagingStep(state, EMPTY_HOPS);
  useEffect(() => { if (step === "next") loadMore(); }, [step, state.nextCursor, state.hops, loadMore]);
  return { ...state, loadMore, step };
}

/** Loads the next page when the end of the list comes near (and a button does the same for keyboards and tests). */
function MoreRow({ paged, label }: { paged: { nextCursor: string | null; more: boolean; error: string | null; loadMore: () => void }; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !paged.nextCursor || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) paged.loadMore(); }, { rootMargin: "400px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [paged.nextCursor, paged.loadMore]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!paged.nextCursor && !paged.error) return null;
  return <div ref={ref} className="msg-view-more">
    {paged.error ? <p className="msg-inline-error" role="alert">{paged.error}</p> : null}
    {paged.nextCursor && <button type="button" className="msg-button" disabled={paged.more} onClick={paged.loadMore}>{paged.more ? "Loading…" : label}</button>}
  </div>;
}

function SkeletonRows({ count = 3 }: { count?: number }) {
  return <ul className="msg-view-skeleton" aria-hidden="true">{Array.from({ length: count }, (_, index) => <li key={index}><span className="msg-skel-avatar" /><span className="msg-skel-lines"><span style={{ width: `${40 + (index * 17) % 30}%` }} /><span style={{ width: `${70 - (index * 11) % 25}%` }} /></span></li>)}</ul>;
}

/** A skeleton only after a moment (a fast answer never flashes one). */
function useLate(on: boolean, ms = 150) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) { setLate(false); return undefined; }
    const timer = window.setTimeout(() => setLate(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return late;
}

const EMPTY_HOPS = 6;

// ---------------------------------------------------------------- Threads

export function ThreadsView({ shared, active }: { shared: ViewShared; active: boolean }) {
  // Every visit loads it again (a reply may have arrived since).
  const [visit, setVisit] = useState(0);
  const wasActive = useRef(active);
  useEffect(() => { if (active && !wasActive.current) setVisit((value) => value + 1); wasActive.current = active; }, [active]);
  const seen = shared.onThreadsSeen;
  const load = useCallback((cursor: string | null) => loadThreads(cursor).then((page) => { seen?.(page.threads); return { items: page.threads, nextCursor: page.nextCursor }; }), [seen]);
  const paged = usePaged(load, (thread: FollowedThread) => thread.root.id, visit, active);
  const late = useLate(paged.status === "loading");
  const openThread = (thread: FollowedThread) => shared.go([channelSegment(thread.channel), "t", thread.root.id]);
  const scroll = useViewScroll<HTMLDivElement>("threads", pagedReady(paged), restorePaging(paged));
  return <ViewPane title="Threads" icon={MessagesSquare} shared={shared} active={active} label="Threads" scroll={scroll}>
    {paged.status === "loading" || paged.step === "next" ? (late || paged.step === "next" ? <SkeletonRows /> : null)
      : paged.status === "error" ? <div className="msg-state"><EmptyState icon={CircleAlert} title="Threads could not load" action={{ label: "Retry", onClick: () => setVisit((value) => value + 1) }}>{paged.error}</EmptyState></div>
        : paged.step === "empty" ? <div className="msg-state"><EmptyState icon={MessagesSquare} title="No threads yet">Threads you start, reply to, are mentioned in, or follow show here, newest first.</EmptyState></div>
          : <ul className="msg-thread-cards">
            {paged.items.map((thread) => <ThreadCard key={thread.root.id} thread={thread} shared={shared} openThread={openThread} />)}
          </ul>}
    {paged.status === "ready" && <MoreRow paged={paged} label="Show more threads" />}
  </ViewPane>;
}

/** One followed thread: its root, its latest replies (with replies frames brought since it loaded, MSG-E fixes C), Reply and View thread. */
function ThreadCard({ thread, shared, openThread }: { thread: FollowedThread; shared: ViewShared; openThread: (thread: FollowedThread) => void }) {
  const arrived = (shared.useThreadLive ?? noThreadLive)(thread.root.id);
  const replies = useMemo(() => cardReplies(thread.latestReplies, arrived, Math.max(thread.latestReplies.length, 1)), [thread.latestReplies, arrived]);
  const added = replies.filter((reply) => !thread.latestReplies.some((known) => known.id === reply.id)).length;
  const hidden = Math.max(0, thread.root.replyCount + added - replies.length);
  // MSG-F: the card's own sends (quick reply); once one is back the thread is read (the server moved your read position).
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set());
  const unread = cardUnread(thread.unread, arrived, sent);
  const host = shared.quickReply;
  const open = Boolean(host) && quickReplyOpen(thread.channel, shared.channels);
  return <li className={`msg-thread-card${unread > 0 ? " unread" : ""}`}>
    <header className="msg-thread-card-head">
      <ConversationLabel channel={thread.channel} me={shared.me} />
      {unread > 0 && <span className="msg-new-badge">{unread > 99 ? "99+" : unread} new</span>}
    </header>
    <BriefMessage message={thread.root} shared={shared} channel={thread.channel} />
    {hidden > 0 && <button type="button" className="msg-thread-card-more" onClick={() => openThread(thread)}>{repliesLabel(hidden).replace(/repl(y|ies)/, (word) => `more ${word}`)}</button>}
    {replies.length > 0 && <div className="msg-thread-card-replies">
      {replies.map((reply) => <BriefMessage key={reply.id} message={reply} shared={shared} small channel={thread.channel} />)}
    </div>}
    {host && <CardPending host={host} rootId={thread.root.id} shared={shared} />}
    <footer className="msg-thread-card-foot">
      {host && open ? <QuickReply host={host} thread={thread} shared={shared} onSent={(clientId) => setSent((current) => new Set([...current, clientId]))} />
        : null}
      <button type="button" className="msg-button msg-thread-card-view" onClick={() => openThread(thread)}>View thread</button>
    </footer>
  </li>;
}

/**
 * MSG-F: a reply typed on the card (D1540's Threads view): Enter sends, Shift+Enter is a new line, Escape
 * leaves the box; `@` and `:` lists as in the composer. The reply shows at once as the card's own pending
 * row ("Sending…", or "Not sent" with Retry and Delete, as in the timeline). Only in a conversation of yours.
 */
function QuickReply({ host, thread, shared, onSent }: { host: QuickReplyHost; thread: FollowedThread; shared: ViewShared; onSent: (clientId: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  // MSG-F review (M3, D1604): the thread's draft, the one its thread box keeps (same key): kept as you type,
  // so Back and Forward (or opening the thread) find it.
  const scope = { userId: shared.me, channelId: thread.channel.id, threadRootId: thread.root.id };
  const [opened] = useState(() => displayMentions(host.draft.read(scope), null));
  const [value, setValue] = useState(opened.text);
  const where = isDmKind(thread.channel.kind) ? conversationTitle(thread.channel, shared.me) : `#${thread.channel.name}`;
  const grow = (element: HTMLTextAreaElement) => { element.style.height = "auto"; element.style.height = `${Math.min(element.scrollHeight, 160)}px`; };
  const emoji = host.useSuggest({ ref, value, onText: (text) => { setValue(text); if (ref.current) grow(ref.current); }, channelId: thread.channel.id, userId: shared.me, initialTokens: opened.tokens });
  const save = useRef(() => undefined as void);
  save.current = () => host.draft.write(scope, emoji.stored(ref.current?.value ?? value));
  useEffect(() => {
    if (value === opened.text) return undefined;
    const timer = window.setTimeout(() => save.current(), 300);
    return () => window.clearTimeout(timer);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ref.current && opened.text) grow(ref.current);
    return () => save.current();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // MSG-I review (D1618): one question at a time; Cancel keeps the text in the box.
  const asking = useRef(false);
  const send = () => {
    const text = host.prepare(value, emoji.stored);
    if (text === null || asking.current) return;
    const answer = host.askChannel(thread, [value, text], ref.current);
    if (answer === true) { sendNow(text); return; }
    asking.current = true;
    void answer.then((yes) => { asking.current = false; if (yes) sendNow(text); }, () => { asking.current = false; });
  };
  const sendNow = (text: string) => {
    onSent(host.send(thread, text));
    if (ref.current) { ref.current.value = ""; grow(ref.current); }
    setValue("");
    emoji.setTokens([]);
    host.draft.write(scope, "");
  };
  return <div className="msg-quick-reply">
    <textarea ref={ref} className="msg-reply-box msg-quick-reply-input" rows={1} placeholder="Reply…" defaultValue={opened.text} aria-label={`Reply in the thread in ${thread.channel.title || thread.channel.name}`}
      title={`Reply in ${where} (Enter to send, Shift+Enter for a new line)`} {...emoji.props}
      onKeyDown={(event) => {
        if (emoji.keyDown(event)) return;
        if (emoji.open && event.key === "Enter") { event.preventDefault(); return; }
        const action = quickReplyKey({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing });
        if (action === "send") { event.preventDefault(); send(); }
        // M4 (D1604): Escape leaves the box for the card's View thread (the draft stays), never the page.
        if (action === "blur") { event.preventDefault(); event.stopPropagation(); event.currentTarget.closest(".msg-thread-card")?.querySelector<HTMLElement>(".msg-thread-card-view")?.focus(); }
      }} />
    {emoji.list}
    {value.trim() && <button type="button" className="msg-icon-button msg-quick-reply-send" aria-label="Send reply" title="Send (Enter)" onMouseDown={(event) => event.preventDefault()} onClick={send}><SendHorizontal aria-hidden="true" /></button>}
  </div>;
}

/** MSG-F: the card's replies on their way, and the ones that failed with the timeline's line (Retry, Delete). */
function CardPending({ host, rootId, shared }: { host: QuickReplyHost; rootId: string; shared: ViewShared }) {
  const pending = host.usePending(rootId);
  if (!pending.length) return null;
  return <div className="msg-thread-card-replies msg-card-pending">
    {pending.map((item) => {
      const failed = item.status === "failed";
      return <div key={item.clientId} className={`msg-brief msg-brief-small msg-pending${failed ? " msg-failed" : ""}`} aria-label={failed ? "Reply not sent" : "Sending reply"}>
        <AuthorAvatar author={item.author} small />
        <div className="msg-brief-main">
          <div className="msg-meta"><span className="msg-author">{item.author.name}</span></div>
          <div className="msg-body"><MessageMarkdown markdown={item.markdown} mentions={null} channelId={item.channelId} me={shared.me} context={shared.context} /></div>
          {failed ? <div className="msg-failed-bar" role="alert">
            <span className="msg-failed-text"><CircleAlert aria-hidden="true" /><span>Not sent{item.error && item.error !== "Not sent" ? `: ${item.error}` : "."}{item.retryable ? " It goes again when the connection is back." : ""}</span></span>
            <span className="msg-failed-actions">
              <button type="button" className="msg-button" onClick={() => host.retry(item.clientId)}><RotateCcw aria-hidden="true" />Retry</button>
              <button type="button" className="msg-button" onClick={() => host.discard(item.clientId)}><X aria-hidden="true" />Delete</button>
            </span>
          </div> : <span className="msg-sending">Sending…</span>}
        </div>
      </div>;
    })}
  </div>;
}

// ---------------------------------------------------------------- Mentions

export function MentionsView({ shared, active }: { shared: ViewShared; active: boolean }) {
  const [visit, setVisit] = useState(0);
  const wasActive = useRef(active);
  useEffect(() => { if (active && !wasActive.current) setVisit((value) => value + 1); wasActive.current = active; }, [active]);
  const load = useCallback((cursor: string | null) => loadMentions(cursor).then((page) => ({ items: page.mentions, nextCursor: page.nextCursor })), []);
  const paged = usePaged(load, (hit: MentionHit) => hit.message.id, visit, active);
  const late = useLate(paged.status === "loading");
  const scroll = useViewScroll<HTMLDivElement>("mentions", pagedReady(paged), restorePaging(paged));
  return <ViewPane title="Mentions" icon={AtSign} shared={shared} active={active} label="Mentions" scroll={scroll}>
    {paged.status === "loading" || paged.step === "next" ? (late || paged.step === "next" ? <SkeletonRows /> : null)
      : paged.status === "error" ? <div className="msg-state"><EmptyState icon={CircleAlert} title="Mentions could not load" action={{ label: "Retry", onClick: () => setVisit((value) => value + 1) }}>{paged.error}</EmptyState></div>
        : paged.step === "empty" ? <div className="msg-state"><EmptyState icon={AtSign} title="No mentions yet">When someone @mentions you, or uses @channel in a conversation you are in, it shows here.</EmptyState></div>
          : <ul className="msg-hit-list">
            {/* One link per card, stretched over it (the message's own links and chips sit above it and do their own thing). */}
            {paged.items.map((hit) => <li key={hit.message.id} className="msg-hit msg-hit-card">
              <span className="msg-hit-where">
                <a href={hit.message.href} className="msg-hit-link" aria-label={`Mention in ${isDmKind(hit.channel.kind) ? conversationTitle(hit.channel, shared.me) : `#${hit.channel.name}`}, ${hit.message.author?.name ?? "Unknown"}. Open the message`}
                  onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); shared.openHref(hit.message.href); }}>
                  <ConversationLabel channel={hit.channel} me={shared.me} />
                </a>
                {hit.message.threadRootId && <span className="msg-hit-thread">in a thread</span>}
              </span>
              <BriefMessage message={hit.message} shared={shared} channel={hit.channel} />
            </li>)}
          </ul>}
    {paged.status === "ready" && <MoreRow paged={paged} label="Show more mentions" />}
  </ViewPane>;
}

// ---------------------------------------------------------------- Search

/** A hit's files in one line (review C B4): the first file's kind and name, "+2 more". */
function HitFilesLine({ files }: { files: NonNullable<SearchHit["files"]> }) {
  const first = files.items[0];
  // MSG-H (D1611): the first file's kind, named; a hit carries the preview kind, which stands for the stored type's family.
  return <FilesLine kind={fileKindOf(mimeOfPreviewKind(first?.previewKind), first?.name)} name={first?.name ?? ""} more={moreFilesText(files.count)} title={files.items.map((item) => item.name).join(", ")} />;
}

/**
 * The compact files line (search hits; MSG-J: Threads cards and Mentions rows): the kind icon, named, then
 * the first name and "+N more". MSG-J review (D1621): the name truncates in its own isolated span; the
 * count never does, and no character in the name can reorder it.
 */
function FilesLine({ kind, name, more, title, className = "" }: { kind: string; name: string; more: string | null; title: string; className?: string }) {
  return <span className={`msg-hit-files${className ? ` ${className}` : ""}`} title={title}><FileKindIcon kind={kind} />
    <span className="msg-files-text"><span className="msg-files-name">{name}</span>{more && <span className="msg-files-more">{` ${more}`}</span>}</span>
  </span>;
}

const SEARCH_DEBOUNCE_MS = 300;

export function SearchView({ shared, active, query }: { shared: ViewShared; active: boolean; query: SearchQuery }) {
  // The field is uncontrolled (as Messages' other text boxes, D1530); `text` mirrors it for the debounce and the list.
  const [text, setText] = useState(query.q);
  const inputRef = useRef<HTMLInputElement>(null);
  // The URL is the truth: Back and Forward bring their query back into the box.
  useEffect(() => {
    setText((current) => current.trim() === query.q.trim() ? current : query.q);
    const input = inputRef.current;
    if (input && input.value.trim() !== query.q.trim()) input.value = query.q;
  }, [query.q]);
  useEffect(() => { if (active && !shared.phone) inputRef.current?.focus({ preventScroll: true }); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  // The latest query (a filter changed within the debounce must not be undone by the words' apply).
  const queryRef = useRef(query);
  queryRef.current = query;
  const apply = (next: Partial<SearchQuery>, replace = true) => shared.go(["search"], { replace, search: formatSearchQuery({ ...queryRef.current, ...next }) });
  // While an operator's value is being picked from the list (`in:fi…`), nothing is searched yet (no "No messages match" flashing).
  const [operatorOpen, setOperatorOpen] = useState(false);
  useEffect(() => {
    if (text.trim() === query.q.trim() || operatorOpen) return undefined;
    const timer = window.setTimeout(() => apply({ q: text }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text, operatorOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Writes the field (a pick, a filter) and searches it at once. */
  const writeField = (next: string, caret?: number) => {
    const input = inputRef.current;
    if (input) { input.value = next; if (caret !== undefined && document.activeElement === input) input.setSelectionRange(caret, caret); }
    setText(next);
  };

  const [attempt, setAttempt] = useState(0);
  const key = `${query.q}\u0000${query.channel}\u0000${query.from}\u0000${attempt}`;
  // A failure belongs to the search it came from: an older one's never hides this one's "Show more".
  const [failed, setFailed] = useState<{ key: string; title: string; text: string } | null>(null);
  const failure = failed && failed.key === key ? failed : null;
  const keyRef = useRef(key);
  keyRef.current = key;
  const load = useCallback((cursor: string | null) => {
    const mine = keyRef.current;
    return searchMessages({ q: query.q, channel: query.channel || undefined, from: query.from || undefined, cursor })
      .then((page) => { if (cursor === null && keyRef.current === mine) setFailed(null); return { items: page.hits, nextCursor: page.nextCursor }; }, (reason) => {
        if (cursor === null && keyRef.current === mine) setFailed({ key: mine, ...searchProblem(errorCode(reason), errorStatus(reason), retryAfterSeconds(reason)) });
        throw reason;
      });
  }, [query.q, query.channel, query.from]);
  const paged = usePaged(load, (hit: SearchHit) => hit.message.id, key, active && Boolean(query.q.trim()));
  const late = useLate(paged.status === "loading" && Boolean(query.q.trim()));

  // D1560: the two pickers read and write `in:` / `from:` in the query itself (one source of truth).
  const dmPeople = useCallback((channel: ChannelSummary) => channel.people.filter((person) => person.id !== shared.me), [shared.me]);
  const conversations = useMemo(() => {
    const options = [{ value: "", label: "Any conversation" }];
    const named = shared.channels.flatMap((channel) => {
      if (!isDmKind(channel.kind)) return [{ value: `in:#${channel.name}`, label: `#${channel.name}`, dm: false }];
      // `in:@person` is your 1:1 DM with them; a group conversation has no operator (search it from its own header).
      const others = dmPeople(channel);
      return channel.kind === "dm" && others.length === 1 ? [{ value: personOperator("in", others[0]!.name), label: others[0]!.name, dm: true }] : [];
    });
    named.sort((left, right) => Number(left.dm) - Number(right.dm) || left.label.localeCompare(right.label));
    return [...options, ...named.map(({ value, label }) => ({ value, label }))];
  }, [shared.channels, dmPeople]);
  // An `in:` naming no conversation of yours (a partly typed `in:fi`) is not shown as a filter (review C B1): the page says "Nothing matches in:fi".
  const typedIn = readOperator(query.q, "in") ?? "";
  const inValue = conversations.some((option) => option.value === typedIn) ? typedIn : "";
  const conversationOptions = conversations;
  const [people, setPeople] = useState<MessageAuthor[]>([]);
  const findPeople = useCallback((q: string) => { dmCandidates(q).then((result) => setPeople(result.people), () => undefined); }, []);
  useEffect(() => { findPeople(""); }, [findPeople]);
  const fromValue = readOperator(query.q, "from") ?? "";
  const personOptions = useMemo(() => {
    const options = [{ value: "", label: "Anyone" }, { value: "from:me", label: "You" }, ...people.filter((person) => person.id !== shared.me).map((person) => ({ value: personOperator("from", person.name), label: person.name }))];
    if (fromValue && !options.some((option) => option.value === fromValue)) options.push({ value: fromValue, label: fromValue.replace(/^from:/, "").replace(/"/g, "").replace(/^@/, "") });
    return options;
  }, [people, fromValue, shared.me]);
  const setFilter = (operator: "in" | "from", value: string) => {
    const next = setOperator(inputRef.current?.value ?? text, operator, value || null);
    writeField(next);
    // Links from before operators carried `channel=` / `from=`: a picker now owns the filter.
    apply({ q: next, ...(operator === "in" ? { channel: "" } : { from: "" }) });
  };

  // The operator suggestion list (D1560): keys as Messages' other lists (↑/↓, Enter or Tab pick, Escape closes).
  const [caret, setCaret] = useState(0);
  const [listOpen, setListOpen] = useState(false);
  // No row is highlighted until ↓/↑ (review C B1): Enter searches what was typed.
  const [activeRow, setActiveRow] = useState(-1);
  const [remote, setRemote] = useState<{ token: string; items: Suggestion[] } | null>(null);
  const token = tokenAt(text, caret);
  const local = localSuggestions(token);
  const remoteQuery = token.text.slice(0, caret - token.start).slice(0, 60);
  useEffect(() => {
    if (!local.remote || !listOpen) return undefined;
    const q = remoteQuery;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      searchSuggest(q, controller.signal).then((result) => setRemote({ token: q, items: result.suggestions.filter((item) => item.operator.startsWith(`${token.operator}:`)).map((item) => ({ key: `${item.kind}:${item.id}:${item.operator}`, label: item.label, detail: item.operator, insert: item.operator, private: item.private, remote: true })) }), () => undefined);
    }, 120);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [local.remote, listOpen, token.text, token.start, token.operator, caret]);
  // Rows answer the word being typed now: an older query's rows are never shown or picked (review C B1).
  const fresh = remote && remote.token === remoteQuery ? remote.items : [];
  const suggestions = rankSuggestions(local.remote ? [...local.items, ...fresh.filter((item) => !local.items.some((own) => own.insert === item.insert))] : local.items, token);
  const showList = listOpen && suggestions.length > 0;
  const pickingValue = showList && token.operator !== null;
  useEffect(() => { setOperatorOpen(pickingValue); }, [pickingValue]);
  useEffect(() => { setActiveRow(-1); }, [token.text]);
  const readCaret = () => { const input = inputRef.current; if (input) setCaret(input.selectionStart ?? input.value.length); };
  const pick = (suggestion: Suggestion) => {
    const current = inputRef.current?.value ?? text;
    const next = applySuggestion(current, tokenAt(current, caret), suggestion.insert);
    writeField(next.text, next.caret);
    setCaret(next.caret);
    // An operator name stays open for its value; a full operator closes the list and searches.
    setListOpen(suggestion.insert.endsWith(":"));
    if (!suggestion.insert.endsWith(":")) apply({ q: next.text });
    inputRef.current?.focus({ preventScroll: true });
  };
  const [help, setHelp] = useState(false);
  const listId = "msg-search-suggest";

  const toolbar = <div className="msg-search-bar">
    <form className="msg-search-field" role="search" noValidate onSubmit={(event) => { event.preventDefault(); setListOpen(false); apply({ q: inputRef.current?.value ?? text }); }}>
      <Search aria-hidden="true" />
      <input ref={inputRef} type="search" defaultValue={query.q} maxLength={200} placeholder="Search messages, or use in: from: has:" aria-label="Search messages" enterKeyHint="search"
        role="combobox" aria-autocomplete="list" aria-expanded={showList} aria-controls={showList ? listId : undefined} aria-activedescendant={showList && activeRow >= 0 ? `${listId}-${Math.min(activeRow, suggestions.length - 1)}` : undefined}
        onInput={(event) => { setText(event.currentTarget.value); setCaret(event.currentTarget.selectionStart ?? event.currentTarget.value.length); setListOpen(true); }}
        onSelect={readCaret} onBlur={() => window.setTimeout(() => setListOpen(false), 120)}
        onKeyDown={(event) => {
          const action = suggestKeyAction(event.key, { open: showList || (listOpen && event.key === "Escape" && suggestions.length > 0), count: suggestions.length, active: activeRow });
          if (!action) return;
          event.preventDefault();
          if (action === "close") { setListOpen(false); return; }
          if (action === "down") setActiveRow((value) => (value + 1) % suggestions.length);
          else if (action === "up") setActiveRow((value) => (value <= 0 ? suggestions.length : value) - 1);
          else pick(suggestions[Math.min(Math.max(activeRow, 0), suggestions.length - 1)]!);
        }} />
      {showList && <ul id={listId} className="msg-suggest-list" role="listbox" aria-label="Search operators">
        {suggestions.map((item, index) => <li key={item.key} id={`${listId}-${index}`} role="option" aria-selected={index === activeRow} className={index === activeRow ? "active" : ""}
          onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setActiveRow(index)} onClick={() => pick(item)}>
          {item.private ? <Lock aria-hidden="true" /> : null}<span className="msg-suggest-label">{item.label}</span>{item.detail && <span className="msg-suggest-detail">{item.detail}</span>}
        </li>)}
      </ul>}
      <button type="button" className="msg-icon-button msg-search-help" aria-label="Search operators" title="Search operators" aria-expanded={help} onClick={() => setHelp((value) => !value)}><CircleHelp /></button>
      {help && <div className="msg-help-popover" role="dialog" aria-label="Search operators">
        <header><strong>Narrow a search</strong><button type="button" className="msg-icon-button" aria-label="Close" onClick={() => setHelp(false)}><X /></button></header>
        <dl>{OPERATORS.map((item) => <div key={item.operator}><dt><code>{item.example}</code></dt><dd>{item.help}</dd></div>)}</dl>
        <p>Combine them with words: <code>deploy in:#ops from:me</code>. Quote names with spaces: <code>from:"@Priya Patel"</code>.</p>
      </div>}
    </form>
    <div className="msg-search-filters">
      <Select variant="chip" label="Conversation" value={inValue} options={conversationOptions} onChange={(value) => setFilter("in", value)} searchable="auto" className="msg-search-filter" />
      <Select variant="chip" label="From" value={fromValue} options={personOptions} onChange={(value) => setFilter("from", value)} searchable onSearch={findPeople} emptyText="Nobody matches" className="msg-search-filter" />
    </div>
  </div>;

  const openHit = (hit: SearchHit) => shared.openHref(hit.message.href);
  const words = plainWords(query.q);
  const onlyOperators = operatorsOnly(query.q);
  const problems = operatorProblems(query.q);
  const named = nameFilters(query.q);
  const scroll = useViewScroll<HTMLDivElement>(`search:${formatSearchQuery(query)}`, !query.q.trim() || pagedReady(paged), restorePaging(paged, !!query.q.trim() && failure === null));
  return <ViewPane title="Search" icon={Search} shared={shared} active={active} label="Search messages" toolbar={toolbar} scroll={scroll}>
    {problems.length > 0 && <p className="msg-muted msg-search-note" role="note">{problems.join(" ")}</p>}
    {!query.q.trim() ? <div className="msg-state"><EmptyState icon={Search} title="Search your conversations">Find messages in the channels and direct messages you can read. Narrow it down with the filters, or type operators such as in:#general, from:me or has:file (the ? lists them all).</EmptyState></div>
      : paged.status === "loading" || paged.step === "next" ? (late || paged.step === "next" ? <><p className="msg-muted msg-search-status" role="status">Searching…</p><SkeletonRows count={4} /></> : null)
        : paged.status === "error" ? <div className="msg-state"><EmptyState icon={CircleAlert} title={failure?.title ?? "Search could not load"} action={{ label: "Try again", onClick: () => setAttempt((value) => value + 1) }}>{failure?.text ?? paged.error}</EmptyState></div>
          : paged.step === "stuck" ? <p className="msg-muted msg-search-status" role="status">{onlyOperators ? "Nothing yet in the newest messages: keep searching older ones." : "No matches in the newest messages yet."}</p>
          : paged.step === "empty" ? <div className="msg-state"><EmptyState icon={SearchX} title={named.length ? `Nothing matches ${named.join(" ")}` : "No messages match"}>{named.length
            ? "Check the name, or pick a conversation or a person from the filters."
            : `Nothing found for “${query.q}”${query.channel || query.from ? " with these filters" : ""}. Check the spelling, or try fewer words or operators.`}</EmptyState></div>
            : <ul className="msg-hit-list" aria-label="Results">
              {paged.items.map((hit) => <li key={hit.message.id}>
                <a href={hit.message.href} className="msg-hit msg-search-hit" onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); openHit(hit); }}>
                  <AuthorAvatar author={hit.message.author} />
                  <span className="msg-hit-main">
                    <span className="msg-meta">
                      <span className="msg-author">{hit.message.author?.name ?? "Unknown"}</span>
                      {hit.message.author?.kind === "agent" && <AuthorMarks author={hit.message.author} />}
                      {hitPlace(hit.message.author?.name ?? "", { ...hit.channel, title: conversationTitle(hit.channel, shared.me) }).joiner === "·"
                        ? <><span className="msg-hit-in" aria-hidden="true">·</span><span className="msg-conv-label"><span>Direct message</span></span></>
                        : <><span className="msg-hit-in">in</span><ConversationLabel channel={hit.channel} me={shared.me} /></>}
                      <span className="msg-time"><time dateTime={hit.message.createdAt} title={fullTimeLabel(hit.message.createdAt)}>{whenLabel(hit.message.createdAt)}</time></span>
                    </span>
                    {hit.snippet && <span className="msg-hit-snippet">{highlightParts(plainMentions(hit.snippet, null), words).map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</span>}
                    {hit.files && <HitFilesLine files={hit.files} />}
                  </span>
                </a>
              </li>)}
            </ul>}
    {query.q.trim() && paged.status === "ready" && failure === null && <MoreRow paged={paged} label={onlyOperators ? "Search older messages" : "Show more results"} />}
  </ViewPane>;
}
