import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AtSign, ChevronLeft, CircleAlert, Hash, Lock, MessagesSquare, Search, SearchX } from "lucide-react";
import { hitPlace, isDmKind, type ChannelBrief, type ChannelSummary, type FollowedThread, type MentionHit, type MessageAuthor, type MessageView, type SearchHit } from "../../shared/messages";
import type { RenderContext } from "../chat/markdown/render";
import { Avatar } from "../ui/Avatar";
import { EmptyState } from "../ui/EmptyState";
import { Select } from "../ui/Select";
import { dmCandidates, errorCode, errorStatus, failureText, loadMentions, loadThreads, retryAfterSeconds, searchMessages } from "./api";
import { DmAvatar } from "./ChannelList";
import { conversationTitle } from "./dmModel";
import { MessageMarkdown } from "./MessageText";
import { plainMentions } from "./messageMentionsModel";
import { channelSegment, formatSearchQuery, type SearchQuery } from "./routeModel";
import { fullTimeLabel, repliesLabel } from "./timelineModel";
import { appendPage, conversationOptions, highlightParts, pagingStep, searchProblem, whenLabel } from "./viewsModel";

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
};

// ---------------------------------------------------------------- shared pieces

function ViewPane({ title, icon: Icon, shared, active, children, label, toolbar }: { title: string; icon: typeof Hash; shared: ViewShared; active: boolean; children: ReactNode; label: string; toolbar?: ReactNode }) {
  return <section className="msg-channel-pane msg-view-pane" aria-label={label} data-active={active ? "true" : "false"}>
    <header className="msg-channel-header msg-view-header">
      {shared.phone && <button type="button" className="msg-icon-button msg-back" aria-label="All conversations" onClick={shared.onBack}><ChevronLeft /></button>}
      <div className="msg-channel-title"><h1><Icon aria-hidden="true" /><span>{title}</span></h1></div>
    </header>
    {toolbar}
    <div className="msg-view-scroll">{children}</div>
  </section>;
}

/** A conversation's name in a list: `#name` (a lock for private), or a DM's people with their picture. */
export function ConversationLabel({ channel, me }: { channel: Pick<ChannelBrief, "kind" | "name" | "title" | "people">; me: string }) {
  if (isDmKind(channel.kind)) return <span className="msg-conv-label"><DmAvatar people={channel.people} me={me} /><span>{conversationTitle(channel, me)}</span></span>;
  const Icon = channel.kind === "private" ? Lock : Hash;
  return <span className="msg-conv-label"><Icon aria-hidden="true" /><span>{channel.name}</span></span>;
}

/** One message as the views show it: avatar, name, time, and its Markdown with chips (no toolbar). */
function BriefMessage({ message, shared, small = false }: { message: MessageView; shared: ViewShared; small?: boolean }) {
  return <div className={`msg-brief${small ? " msg-brief-small" : ""}${message.mentions?.me && message.author?.id !== shared.me ? " msg-mentions-me" : ""}`}>
    <Avatar name={message.author?.name ?? "?"} url={message.author?.avatarUrl} integration={message.author?.kind === "integration"} className={`msg-avatar${small ? " msg-avatar-sm" : ""}`} />
    <div className="msg-brief-main">
      <div className="msg-meta"><span className="msg-author">{message.author?.name ?? "Unknown"}</span><span className="msg-time"><time dateTime={message.createdAt} title={fullTimeLabel(message.createdAt)}>{whenLabel(message.createdAt)}</time></span></div>
      {message.deleted ? <p className="msg-tombstone">This message was deleted.</p>
        : message.blocks?.length ? <div className="msg-body"><p className="msg-card-fallback">{message.text}</p></div>
          : <div className="msg-body"><MessageMarkdown markdown={message.markdown} mentions={message.mentions ?? null} channelId={message.channelId} me={shared.me} context={shared.context} /></div>}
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
  return <ViewPane title="Threads" icon={MessagesSquare} shared={shared} active={active} label="Threads">
    {paged.status === "loading" || paged.step === "next" ? (late || paged.step === "next" ? <SkeletonRows /> : null)
      : paged.status === "error" ? <div className="msg-state"><EmptyState icon={CircleAlert} title="Threads could not load" action={{ label: "Retry", onClick: () => setVisit((value) => value + 1) }}>{paged.error}</EmptyState></div>
        : paged.step === "empty" ? <div className="msg-state"><EmptyState icon={MessagesSquare} title="No threads yet">Threads you start, reply to, are mentioned in, or follow show here, newest first.</EmptyState></div>
          : <ul className="msg-thread-cards">
            {paged.items.map((thread) => {
              const hidden = Math.max(0, thread.root.replyCount - thread.latestReplies.length);
              return <li key={thread.root.id} className={`msg-thread-card${thread.unread > 0 ? " unread" : ""}`}>
                <header className="msg-thread-card-head">
                  <ConversationLabel channel={thread.channel} me={shared.me} />
                  {thread.unread > 0 && <span className="msg-new-badge">{thread.unread > 99 ? "99+" : thread.unread} new</span>}
                </header>
                <BriefMessage message={thread.root} shared={shared} />
                {hidden > 0 && <button type="button" className="msg-thread-card-more" onClick={() => openThread(thread)}>{repliesLabel(hidden).replace(/repl(y|ies)/, (word) => `more ${word}`)}</button>}
                {thread.latestReplies.length > 0 && <div className="msg-thread-card-replies">
                  {thread.latestReplies.map((reply) => <BriefMessage key={reply.id} message={reply} shared={shared} small />)}
                </div>}
                <footer className="msg-thread-card-foot">
                  <button type="button" className="msg-reply-box" onClick={() => openThread(thread)} aria-label={`Reply in the thread in ${thread.channel.title || thread.channel.name}`}>Reply…</button>
                  <button type="button" className="msg-button" onClick={() => openThread(thread)}>View thread</button>
                </footer>
              </li>;
            })}
          </ul>}
    {paged.status === "ready" && <MoreRow paged={paged} label="Show more threads" />}
  </ViewPane>;
}

// ---------------------------------------------------------------- Mentions

export function MentionsView({ shared, active }: { shared: ViewShared; active: boolean }) {
  const [visit, setVisit] = useState(0);
  const wasActive = useRef(active);
  useEffect(() => { if (active && !wasActive.current) setVisit((value) => value + 1); wasActive.current = active; }, [active]);
  const load = useCallback((cursor: string | null) => loadMentions(cursor).then((page) => ({ items: page.mentions, nextCursor: page.nextCursor })), []);
  const paged = usePaged(load, (hit: MentionHit) => hit.message.id, visit, active);
  const late = useLate(paged.status === "loading");
  return <ViewPane title="Mentions" icon={AtSign} shared={shared} active={active} label="Mentions">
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
              <BriefMessage message={hit.message} shared={shared} />
            </li>)}
          </ul>}
    {paged.status === "ready" && <MoreRow paged={paged} label="Show more mentions" />}
  </ViewPane>;
}

// ---------------------------------------------------------------- Search

const SEARCH_DEBOUNCE_MS = 300;

export function SearchView({ shared, active, query }: { shared: ViewShared; active: boolean; query: SearchQuery }) {
  const [text, setText] = useState(query.q);
  const inputRef = useRef<HTMLInputElement>(null);
  // The URL is the truth: Back and Forward bring their query back into the box.
  useEffect(() => { setText((current) => current.trim() === query.q.trim() ? current : query.q); }, [query.q]);
  useEffect(() => { if (active && !shared.phone) inputRef.current?.focus({ preventScroll: true }); }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  // The latest query (a filter changed within the debounce must not be undone by the words' apply).
  const queryRef = useRef(query);
  queryRef.current = query;
  const apply = (next: Partial<SearchQuery>, replace = true) => shared.go(["search"], { replace, search: formatSearchQuery({ ...queryRef.current, ...next }) });
  useEffect(() => {
    if (text.trim() === query.q.trim()) return undefined;
    const timer = window.setTimeout(() => apply({ q: text }), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // Filters: the conversation (your channels and DMs) and the person (found as you type).
  const conversationLabel = useCallback((channel: Pick<ChannelSummary, "kind" | "name" | "title">) => isDmKind(channel.kind) ? conversationTitle(channel as ChannelSummary, shared.me) : `#${channel.name}`, [shared.me]);
  const conversations = useMemo(() => conversationOptions(shared.channels, conversationLabel), [shared.channels, conversationLabel]);
  const [people, setPeople] = useState<MessageAuthor[]>([]);
  const named = useRef(new Map<string, string>());
  for (const person of people) named.current.set(person.id, person.name);
  const findPeople = useCallback((q: string) => { dmCandidates(q).then((result) => setPeople(result.people), () => undefined); }, []);
  useEffect(() => { findPeople(""); }, [findPeople]);
  const personOptions = useMemo(() => {
    const options = [{ value: "", label: "Anyone" }, ...people.map((person) => ({ value: person.id, label: person.name }))];
    if (shared.me && !people.some((person) => person.id === shared.me)) options.splice(1, 0, { value: shared.me, label: "You" });
    if (query.from && !options.some((option) => option.value === query.from)) options.push({ value: query.from, label: named.current.get(query.from) ?? "Chosen person" });
    return options;
  }, [people, query.from, shared.me]);

  const toolbar = <div className="msg-search-bar">
    <form className="msg-search-field" role="search" noValidate onSubmit={(event) => { event.preventDefault(); apply({ q: text }); }}>
      <Search aria-hidden="true" />
      <input ref={inputRef} type="search" value={text} maxLength={200} placeholder="Search messages" aria-label="Search messages" enterKeyHint="search" onChange={(event) => setText(event.target.value)} />
    </form>
    <div className="msg-search-filters">
      <Select variant="chip" label="Conversation" value={query.channel} options={conversations} onChange={(value) => apply({ channel: value })} searchable="auto" className="msg-search-filter" />
      <Select variant="chip" label="From" value={query.from} options={personOptions} onChange={(value) => apply({ from: value })} searchable onSearch={findPeople} emptyText="Nobody matches" className="msg-search-filter" />
    </div>
  </div>;

  const openHit = (hit: SearchHit) => shared.openHref(hit.message.href);
  return <ViewPane title="Search" icon={Search} shared={shared} active={active} label="Search messages" toolbar={toolbar}>
    {!query.q.trim() ? <div className="msg-state"><EmptyState icon={Search} title="Search your conversations">Find messages in the channels and direct messages you can read. Narrow it down to one conversation or one person with the filters.</EmptyState></div>
      : paged.status === "loading" || paged.step === "next" ? (late || paged.step === "next" ? <><p className="msg-muted msg-search-status" role="status">Searching…</p><SkeletonRows count={4} /></> : null)
        : paged.status === "error" ? <div className="msg-state"><EmptyState icon={CircleAlert} title={failure?.title ?? "Search could not load"} action={{ label: "Try again", onClick: () => setAttempt((value) => value + 1) }}>{failure?.text ?? paged.error}</EmptyState></div>
          : paged.step === "stuck" ? <p className="msg-muted msg-search-status" role="status">No matches in the newest messages yet.</p>
          : paged.step === "empty" ? <div className="msg-state"><EmptyState icon={SearchX} title="No messages match">{`Nothing found for “${query.q}”${query.channel || query.from ? " with these filters" : ""}. Check the spelling, or try fewer words.`}</EmptyState></div>
            : <ul className="msg-hit-list" aria-label="Results">
              {paged.items.map((hit) => <li key={hit.message.id}>
                <a href={hit.message.href} className="msg-hit msg-search-hit" onClick={(event) => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); openHit(hit); }}>
                  <Avatar name={hit.message.author?.name ?? "?"} url={hit.message.author?.avatarUrl} integration={hit.message.author?.kind === "integration"} className="msg-avatar" />
                  <span className="msg-hit-main">
                    <span className="msg-meta">
                      <span className="msg-author">{hit.message.author?.name ?? "Unknown"}</span>
                      {hitPlace(hit.message.author?.name ?? "", { ...hit.channel, title: conversationTitle(hit.channel, shared.me) }).joiner === "·"
                        ? <><span className="msg-hit-in" aria-hidden="true">·</span><span className="msg-conv-label"><span>Direct message</span></span></>
                        : <><span className="msg-hit-in">in</span><ConversationLabel channel={hit.channel} me={shared.me} /></>}
                      <span className="msg-time"><time dateTime={hit.message.createdAt} title={fullTimeLabel(hit.message.createdAt)}>{whenLabel(hit.message.createdAt)}</time></span>
                    </span>
                    <span className="msg-hit-snippet">{highlightParts(plainMentions(hit.snippet, null), query.q).map((part, index) => part.hit ? <mark key={index}>{part.text}</mark> : <span key={index}>{part.text}</span>)}</span>
                  </span>
                </a>
              </li>)}
            </ul>}
    {query.q.trim() && paged.status === "ready" && failure === null && <MoreRow paged={paged} label="Show more results" />}
  </ViewPane>;
}
