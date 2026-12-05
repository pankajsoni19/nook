import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ArrowDown, Hash, Lock } from "lucide-react";
import type { ChannelView, MessageView } from "../../shared/messages";
import type { ChannelCache } from "./storeModel";
import { dayGroups, FIRST_FRAME_ROWS, tailItems, timelineItems, type TimelineItem } from "./timelineModel";
import { MessageRow, PendingRow, SystemRow } from "./MessageRow";
import {
  bottomVisible, captureAnchor, isPinned, jumpPill, openTarget, READ_AFTER_MS, readTarget, restoreScrollTop, revealScrollTop, rowOpenScrollTop,
  shouldLoadNewer, shouldLoadOlder, UNREAD_TOP_MARGIN_PX, type RowBox, type ScrollAnchor
} from "./scrollModel";

/**
 * The scrolling list of a timeline or a thread (docs/plan/MESSAGES.md §5.6 "Scrolling"): manual
 * anchoring (the maths is in scrollModel.ts), sticky day pills, the "New" line, the jump pill, older
 * pages on scroll up, the read mark after the bottom has been visible a second, roving focus over the
 * rows, and a separate, throttled polite live region for new messages.
 */

/** Where each channel was left, for Back, Forward, and switching back (this tab only). */
const savedPositions = new Map<string, ScrollAnchor | "bottom">();
export const forgetSavedPosition = (key: string) => { savedPositions.delete(key); };

const ANNOUNCE_MS = 4000;
const SKELETON_AFTER_MS = 150;

type TimelineProps = {
  /** The scroll memory key: the channel id, or `thread:<rootId>`. */
  scrollKey: string;
  me: string;
  label: string;
  messages: readonly MessageView[];
  pending: ChannelCache["pending"];
  loaded: boolean;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  newLineSeq: number | null;
  /** The view above the first message (the channel's intro, or the thread's root). */
  head?: ReactNode;
  editingId: string | null;
  pickingId: string | null;
  flashId: string | null;
  /** Open at this message (a permalink). */
  permalinkId: string | null;
  /** Skip day pills (thread pane). */
  days?: boolean;
  /** Open at the top when the rows after the head fit in the view (a thread: its first message whole). */
  headFirst?: boolean;
  /** A thread that could not load: shown in place of the skeleton, with Retry (B4). */
  failed?: ReactNode;
  onLoadOlder?: () => void;
  onLoadNewer?: () => void;
  onJumpLatest?: () => void;
  /** Mark read when the bottom has been visible a second (channels you are a member of). */
  read?: { lastReadSeq: number | null; unread: boolean; hold: boolean; onRead: (seq: number) => void } | null;
};

export function Timeline(props: TimelineProps) {
  const { scrollKey, me, messages, pending, loaded, hasMoreBefore, hasMoreAfter, newLineSeq } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<ScrollAnchor | null>(null);
  const positioned = useRef(false);
  const frame = useRef<number | null>(null);
  const seenSeq = useRef<number>(messages.at(-1)?.seq ?? 0);
  const [pill, setPill] = useState<{ label: string } | null>(null);
  const [newBelow, setNewBelow] = useState(0);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [skeleton, setSkeleton] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const lastAnnounced = useRef({ at: 0, seq: messages.at(-1)?.seq ?? 0 });
  const propsRef = useRef(props);
  propsRef.current = props;
  const partialRef = useRef(false);
  /** Where our last jump to the bottom left scrollTop (its scroll event is ours, not the reader's). */
  const ownBottom = useRef<number | null>(null);

  const items = useMemo(() => timelineItems(messages, pending, { newLineSeq }), [messages, pending, newLineSeq]);
  const allItems = useMemo(() => props.days === false ? items.filter((item) => item.type !== "day") : items, [items, props.days]);
  // A visit that opens at the bottom draws the newest rows first and the rest right after that frame
  // painted (anchored, so nothing moves): a cached channel switch stays within budget (D1518).
  const [full, setFull] = useState(() => (savedPositions.get(scrollKey) ?? "bottom") !== "bottom");
  // Opening at a permalink or at the first unread needs every row (the target may be anywhere).
  const partial = !full && props.permalinkId === null && newLineSeq === null && allItems.length > FIRST_FRAME_ROWS;
  const visibleItems = useMemo(() => partial ? tailItems(allItems, FIRST_FRAME_ROWS) : allItems, [allItems, partial]);
  const groups = useMemo(() => dayGroups(visibleItems), [visibleItems]);
  useEffect(() => {
    if (full || !loaded) return undefined;
    let timer: number | null = null;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setFull(true), 0); });
    return () => { cancelAnimationFrame(frame); if (timer !== null) window.clearTimeout(timer); };
  }, [full, loaded]);
  partialRef.current = partial;
  const lastKey = [...visibleItems].reverse().find((item) => item.type !== "day" && item.type !== "new")?.key ?? null;
  const rovingKey = focusKey && visibleItems.some((item) => item.key === focusKey) ? focusKey : lastKey;

  const rows = useCallback((): RowBox[] => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    if (!scroller || !list) return [];
    const top = scroller.getBoundingClientRect().top - scroller.scrollTop;
    const boxes: RowBox[] = [];
    for (const child of Array.from(list.querySelectorAll<HTMLElement>('[data-anchor="1"]'))) {
      const key = child.dataset.key;
      if (!key) continue;
      const rect = child.getBoundingClientRect();
      boxes.push({ key, top: rect.top - top, height: rect.height });
      // Only rows up to the first visible one matter for the anchor.
      if (rect.bottom > scroller.getBoundingClientRect().top + 1) break;
    }
    return boxes;
  }, []);

  const rowTop = useCallback((key: string): number | null => {
    const scroller = scrollerRef.current;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (!scroller || !row) return null;
    return row.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }, []);

  const metrics = () => {
    const scroller = scrollerRef.current!;
    return { scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight };
  };

  const remember = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const now = metrics();
    // The scroll event of our own jump to the bottom can arrive after the content grew again (an edit box
    // opening, B1): it is not the reader scrolling up, so the view stays pinned.
    const ours = ownBottom.current !== null && Math.abs(now.scrollTop - ownBottom.current) < 1;
    ownBottom.current = null;
    pinned.current = (ours && pinned.current) || (isPinned(now) && !propsRef.current.hasMoreAfter);
    anchor.current = captureAnchor(rows(), now.scrollTop);
    savedPositions.set(scrollKey, pinned.current ? "bottom" : anchor.current ?? "bottom");
  }, [rows, scrollKey]);

  const toBottom = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.scrollTop = scroller.scrollHeight;
    ownBottom.current = scroller.scrollTop;
  };

  /**
   * B1: the message being edited is shown whole, its Save and Cancel included (Up-to-edit on the newest
   * message opened the box behind the composer). At the bottom the view stays pinned there; elsewhere it
   * scrolls the least that shows the row. Runs when editing starts and whenever the edit box grows.
   */
  const revealEditing = useCallback(() => {
    const scroller = scrollerRef.current;
    const id = propsRef.current.editingId;
    if (!scroller || !id) return false;
    const row = scroller.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!row) return false;
    if (pinned.current) { toBottom(); return true; }
    const box = row.getBoundingClientRect();
    const top = box.top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const target = revealScrollTop(top, box.height, metrics());
    if (Math.abs(target - scroller.scrollTop) > 0.5) { scroller.scrollTop = target; anchor.current = captureAnchor(rows(), target); }
    return true;
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Keeps the view where the reader left it after anything changed (rows added, resized, prepended). */
  const settle = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !positioned.current) return;
    if (pinned.current) { toBottom(); return; }
    const kept = anchor.current;
    if (kept) {
      const top = rowTop(kept.key);
      if (top !== null) {
        const target = restoreScrollTop(kept, top);
        if (Math.abs(target - scroller.scrollTop) > 0.5) scroller.scrollTop = target;
      }
    }
    if (propsRef.current.editingId) revealEditing();
  }, [rowTop, revealEditing]);

  // The first paint of a visit: a permalink, where it was left, the first unread, or the bottom.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !loaded) return;
    if (!positioned.current) {
      positioned.current = true;
      const permalink = props.permalinkId ? messages.find((item) => item.id === props.permalinkId) : null;
      const target = openTarget({
        saved: savedPositions.get(scrollKey) ?? null,
        permalinkKey: permalink ? permalink.clientId ?? permalink.id : null,
        unreadKey: newLineSeq !== null && items.some((item) => item.type === "new") ? "new-line" : null,
        headFirst: Boolean(props.headFirst) && (listRef.current?.offsetHeight ?? 0) <= scroller.clientHeight
      });
      if (target.kind === "bottom") toBottom();
      else if (target.kind === "top") scroller.scrollTop = 0;
      else if (target.kind === "row") {
        const top = rowTop(target.key);
        if (top === null) toBottom();
        else scroller.scrollTop = rowOpenScrollTop(top, metrics(), target.key === "new-line" ? UNREAD_TOP_MARGIN_PX :Math.max(48, scroller.clientHeight / 3));
      } else {
        const top = rowTop(target.anchor.key);
        if (top === null) toBottom(); else scroller.scrollTop = restoreScrollTop(target.anchor, top);
      }
      remember();
      // Only what arrives from now on counts as "new below" (not the page that just opened).
      seenSeq.current = messages.at(-1)?.seq ?? 0;
      lastAnnounced.current = { at: 0, seq: seenSeq.current };
      return;
    }
    settle();
  }, [visibleItems, loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // A permalink inside an already positioned timeline (a link clicked in the channel).
  useLayoutEffect(() => {
    if (!positioned.current || !props.permalinkId) return;
    const message = messages.find((item) => item.id === props.permalinkId);
    const scroller = scrollerRef.current;
    if (!message || !scroller) return;
    const top = rowTop(message.clientId ?? message.id);
    if (top === null) return;
    scroller.scrollTop = rowOpenScrollTop(top, metrics(), Math.max(48, scroller.clientHeight / 3));
    remember();
  }, [props.permalinkId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Editing starts (Up in the composer, Edit in a menu or the sheet): the whole edit box in view (B1).
  // Once now, and once more after the edit box fitted its text (its own effect grows it after this one).
  useLayoutEffect(() => {
    if (!positioned.current || !props.editingId) return undefined;
    const keep = pinned.current;
    revealEditing();
    const frame = requestAnimationFrame(() => { if (keep) pinned.current = true; revealEditing(); });
    return () => cancelAnimationFrame(frame);
  }, [props.editingId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Your own send: the view goes to the bottom where it shows (Slack), wherever you had scrolled.
  const pendingIds = useRef(new Set(pending.map((item) => item.clientId)));
  useLayoutEffect(() => {
    const fresh = pending.some((item) => item.status === "sending" && !pendingIds.current.has(item.clientId));
    pendingIds.current = new Set(pending.map((item) => item.clientId));
    if (!fresh || !positioned.current || hasMoreAfter) return;
    pinned.current = true;
    toBottom();
    remember();
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Content that changes size (images, a code block's bar, fonts) keeps the anchor too.
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => settle());
    observer.observe(list);
    return () => observer.disconnect();
  }, [settle]);

  // New messages while scrolled up: counted on the pill, never scrolled to.
  useEffect(() => {
    const last = messages.at(-1)?.seq ?? 0;
    if (!positioned.current || (pinned.current && !hasMoreAfter)) { seenSeq.current = last; setNewBelow(0); return; }
    // Pages loaded while reading back down to the newest are not news.
    if (hasMoreAfter) return;
    const count = messages.filter((item) => item.seq > seenSeq.current && item.author?.id !== me && item.kind === "user").length;
    setNewBelow(count);
  }, [messages, hasMoreAfter, me]);

  // The polite live region: who wrote, at most every few seconds (never the message text).
  useEffect(() => {
    const fresh = messages.filter((item) => item.seq > lastAnnounced.current.seq && item.kind === "user" && item.author?.id !== me);
    if (!fresh.length) return;
    const now = Date.now();
    if (now - lastAnnounced.current.at < ANNOUNCE_MS) return;
    lastAnnounced.current = { at: now, seq: messages.at(-1)!.seq };
    setAnnouncement(fresh.length === 1 ? `New message from ${fresh[0]!.author?.name ?? "someone"}` : `${fresh.length} new messages`);
  }, [messages, me]);

  // A skeleton only when nothing is cached and the page is slow (150 ms).
  useEffect(() => {
    if (loaded) { setSkeleton(false); return undefined; }
    const timer = window.setTimeout(() => setSkeleton(true), SKELETON_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [loaded]);

  const updatePill = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const next = jumpPill({ pinned: pinned.current, hasMoreAfter: propsRef.current.hasMoreAfter, newBelow });
    setPill((current) => current?.label === next?.label ? current : next);
  }, [newBelow]);
  useEffect(updatePill, [updatePill, hasMoreAfter, messages]);

  // Mark read once the bottom has been visible for a second.
  const readTimer = useRef<number | null>(null);
  const checkRead = useCallback(() => {
    const read = propsRef.current.read;
    const scroller = scrollerRef.current;
    if (readTimer.current !== null) { window.clearTimeout(readTimer.current); readTimer.current = null; }
    if (!read || read.hold || !scroller || propsRef.current.hasMoreAfter || !positioned.current) return;
    const last = propsRef.current.messages.at(-1)?.seq ?? null;
    const target = readTarget(last, read.lastReadSeq, read.unread);
    if (target === null || !bottomVisible(metrics())) return;
    readTimer.current = window.setTimeout(() => {
      readTimer.current = null;
      const current = propsRef.current.read;
      if (!current || current.hold || document.visibilityState === "hidden" || !scrollerRef.current || !bottomVisible(metrics())) return;
      const seq = readTarget(propsRef.current.messages.at(-1)?.seq ?? null, current.lastReadSeq, current.unread);
      if (seq !== null) current.onRead(seq);
    }, READ_AFTER_MS);
  }, []);
  useEffect(() => { checkRead(); }, [checkRead, messages, props.read?.lastReadSeq, props.read?.unread, props.read?.hold, loaded]);
  useEffect(() => () => { if (readTimer.current !== null) window.clearTimeout(readTimer.current); }, []);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") checkRead(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [checkRead]);

  const onScroll = () => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!scrollerRef.current) return;
      remember();
      const now = metrics();
      const current = propsRef.current;
      if (pinned.current) { seenSeq.current = current.messages.at(-1)?.seq ?? seenSeq.current; if (newBelow) setNewBelow(0); }
      if (current.onLoadOlder && shouldLoadOlder(now, current.hasMoreBefore, false) && !partialRef.current) current.onLoadOlder();
      if (current.onLoadNewer && shouldLoadNewer(now, current.hasMoreAfter, false)) current.onLoadNewer();
      updatePill();
      checkRead();
    });
  };
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, []);

  const jump = () => {
    if (hasMoreAfter) { pinned.current = true; props.onJumpLatest?.(); return; }
    pinned.current = true;
    toBottom();
    remember();
    setNewBelow(0);
    updatePill();
  };

  // Roving focus: ↑/↓ move between messages, Home/End to the first and last.
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    if (target.dataset.anchor !== "1") return;
    const rowsNow = Array.from(listRef.current!.querySelectorAll<HTMLElement>('[data-anchor="1"]'));
    const at = rowsNow.indexOf(target);
    const next = event.key === "Home" ? rowsNow[0] : event.key === "End" ? rowsNow.at(-1) : rowsNow[at + (event.key === "ArrowUp" ? -1 : 1)];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };

  return <div className="msg-timeline">
    <div ref={scrollerRef} className="msg-scroller" onScroll={onScroll}>
      {!loaded ? (props.failed ?? (skeleton ? <Skeleton /> : null)) : <>
        {partial ? null : !hasMoreBefore ? props.head : <div className="msg-older" role="status">Loading older messages…</div>}
        <div ref={listRef} className="msg-list" role="region" aria-label={props.label} onKeyDown={onKeyDown}
          // Typing in the edit box grows it (and the browser scrolls to the caret): keep the whole box, Save included, in view (B1).
          onInput={() => { if (propsRef.current.editingId) requestAnimationFrame(() => { revealEditing(); }); }}
          onFocus={(event) => { const target = event.target as HTMLElement; if (target.dataset?.anchor === "1" && target.dataset.key) setFocusKey(target.dataset.key); }}>
          {groups.map((group) => <section key={group.key} className="msg-day-group" aria-label={group.label ?? undefined}>
            {group.label && <div className="msg-day" aria-hidden="true"><span>{group.label}</span></div>}
            <ol className="msg-rows">
              {group.items.map((item) => <Item key={item.key} item={item} editingId={props.editingId} pickingId={props.pickingId} flashId={props.flashId} focusable={item.key === rovingKey} />)}
            </ol>
          </section>)}
        </div>
        {hasMoreAfter && <div className="msg-older" role="status">Loading newer messages…</div>}
      </>}
    </div>
    {pill && <button type="button" className="msg-jump" onClick={jump}><ArrowDown aria-hidden="true" />{pill.label}</button>}
    <p className="msg-sr-only" aria-live="polite">{announcement}</p>
  </div>;
}

function Item({ item, editingId, pickingId, flashId, focusable }: { item: TimelineItem; editingId: string | null; pickingId: string | null; flashId: string | null; focusable: boolean }) {
  switch (item.type) {
    case "day": return null;
    case "new": return <li className="msg-new-line" data-key="new-line" aria-label="New messages"><span>New</span></li>;
    case "system": return <SystemRow messages={item.messages} rowKey={item.key} />;
    case "pending": return <PendingRow pending={item.pending} compact={item.compact} rowKey={item.key} />;
    case "message": return <MessageRow message={item.message} compact={item.compact} rowKey={item.key} editing={editingId === item.message.id}
      picking={pickingId === item.message.id} flash={flashId === item.message.id} focusable={focusable} />;
  }
}

function Skeleton() {
  return <div className="msg-skeleton" role="status" aria-label="Loading messages">
    {[78, 52, 90, 64, 40, 84].map((width, index) => <div key={index} className="msg-skeleton-row">
      <span className="msg-skeleton-avatar" />
      <span className="msg-skeleton-lines"><span style={{ width: `${Math.min(30, width / 2)}%` }} /><span style={{ width: `${width}%` }} /></span>
    </div>)}
  </div>;
}

/** The channel's start: who it is for (the empty channel shows only this). */
export function ChannelIntro({ channel, empty }: { channel: ChannelView; empty: boolean }) {
  const Icon = channel.kind === "private" ? Lock : Hash;
  return <div className="msg-intro">
    <span className="msg-intro-icon" aria-hidden="true"><Icon /></span>
    <h3 className="msg-intro-title">{empty ? `Welcome to #${channel.name}` : `This is the very beginning of #${channel.name}`}</h3>
    <p className="msg-intro-text">
      {channel.topic ? channel.topic : channel.kind === "private" ? "A private channel: only the people in it can read it." : "A public channel: everyone on the team can find and join it."}
      {empty && channel.you.canPost ? " Send the first message below." : ""}
    </p>
  </div>;
}
