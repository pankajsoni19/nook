import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Megaphone } from "lucide-react";
import { AgentAvatar } from "./agentAvatar";
import type { MentionableAgent, MentionableResponse } from "../../shared/messages";
import { Avatar } from "../ui/Avatar";
import { caretRect, popoverPlace } from "../ui/caretPopover";
import { findMentionTrigger, mentionKeyAction, type MentionTrigger } from "../ui/mentions/mentionModel";
import { resetMentionAvatars, seedMentionAvatars } from "../ui/mentions/mentionAvatars";
import "../ui/mentions/mentions.css";
import { errorCode, mentionable } from "./api";
import { agentRows, holdsAgent, withAgents, insertMentionRow, mentionListCloses, mentionRows, mergeKnownNames, moveRow, orderMentionRows, rebaseTokens, textEdit, tokensAfterPick, type ChannelMentionRule, type MentionRow, type MentionToken } from "../ui/mentions/mentionTokensModel";
import { useUncontrolledEmoji } from "./useComposerEmoji";
import { editThroughBrowser, recordHistory, settleEdit, settleHistory, snapSelection, startHistory, unitAtCaret, type BoxHistory } from "../ui/mentions/mentionUnits";
import { standingTokens as standing, storedStanding } from "./composerModel";

/**
 * The @ list and the `:` list on Messages' UNCONTROLLED textareas (the composer, the thread composer,
 * the inline edit; D1530, docs/plan/MESSAGES.md §7.3). Same rules as the emoji list: the list takes the
 * keys first (↑/↓ move, Enter or Tab pick and never send, Escape closes the list only), and when both
 * could open, the trigger nearer the caret wins (as MentionTextarea does). People come from the
 * conversation's `/mentionable` (members first, people not in it marked, `@channel` when you may).
 *
 * D1545: a pick writes `@Name` (or `@channel`) into the box, never the stored syntax, and the box keeps
 * a token for it; `stored()` turns the text into what is sent or saved (mentionTokensModel's
 * `storedMentions`). The members' names the list resolved here also let a typed exact `@Full Name`
 * convert, and a typed `@channel` converts when you may use it.
 *
 * MSG-F (D1602): a mention is one unit, through the shared ../ui/mentions/mentionUnits (the card comment
 * boxes' rules, D1736/D1741) on these uncontrolled boxes: Backspace right after a whole mention (Delete
 * right before one) takes it as one undoable step; the caret never rests inside one and a selection
 * takes whole mentions (`snapSelection`), so typing inside is not possible; an edit that still breaks
 * one (a word deletion, a drop, an IME) removes the whole "@Name" and keeps what was typed; the box
 * keeps its own history of text and tokens, so Ctrl/⌘+Z and redo bring a mention back as a mention.
 * Programmatic writes (the format bar, an emoji) only move tokens, as before.
 */

const CACHE_MS = 30_000;
/** Per person and conversation (MSG-B review B8): `<userId>:<channelId>:<query>`. */
const cache = new Map<string, { at: number; response: MentionableResponse }>();
/** Members' names the list resolved, per person and conversation (`<userId>:<channelId>`). */
const knownNames = new Map<string, Map<string, string | null>>();
let cacheOwner: string | null = null;

/** Tests, and a different person signing in on this tab: forget cached lists, names and pictures. */
export const resetMentionableCache = () => { cache.clear(); knownNames.clear(); cacheOwner = null; };

/** T809: who can be mentioned changed (the stream's `mentionables.changed`): the next @ asks again. */
export const forgetMentionables = () => cache.clear();

/** Everything cached belongs to one person: another one starts empty (an in-app sign-out keeps the page). */
export function claimMentionCaches(userId: string) {
  if (cacheOwner === userId) return;
  if (cacheOwner !== null) { cache.clear(); knownNames.clear(); resetMentionAvatars(); }
  cacheOwner = userId;
}

const cacheKey = (userId: string, channelId: string, q: string) => `${userId}:${channelId}:${q.toLowerCase()}`;
function cached(userId: string, channelId: string, q: string): MentionableResponse | null {
  const hit = cache.get(cacheKey(userId, channelId, q));
  return hit && Date.now() - hit.at < CACHE_MS ? hit.response : null;
}

async function lookup(userId: string, channelId: string, q: string, signal: AbortSignal): Promise<MentionableResponse> {
  claimMentionCaches(userId);
  const hit = cached(userId, channelId, q);
  if (hit) return hit;
  const response = await mentionable(channelId, q, signal);
  if (cacheOwner !== userId) return response;
  seedMentionAvatars(response.people);
  if (cache.size > 200) cache.clear();
  cache.set(cacheKey(userId, channelId, q), { at: Date.now(), response });
  const namesKey = `${userId}:${channelId}`;
  knownNames.set(namesKey, mergeKnownNames(knownNames.get(namesKey) ?? new Map(), response.people));
  return response;
}

type Status = "loading" | "ready" | "error" | "limited";

type SuggestOptions = {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onText: (text: string) => void;
  channelId: string | null;
  /** The person typing (the caches are theirs only). */
  userId: string;
  /** You may use `@channel` here: a typed `@channel` converts on send. */
  canMentionChannel?: boolean;
  /** Tokens the box starts with (a draft or a message opened for editing, `displayMentions`). */
  initialTokens?: MentionToken[];
  /** Who wrote last in the conversation (the list's order), when the timeline is at hand. */
  activity?: () => ReadonlyMap<string, number>;
  /** Review C B3: `@channel` here (never in a 1:1 DM), or why it is shown disabled. */
  channelRule?: ChannelMentionRule;
  /** MSG-E (D1584): the list offers agents (`you.canMentionAgents`; never in the inline edit: edits start no run). */
  agents?: boolean;
  /** MSG-E: an agent was picked (the composer's first-use note). */
  onAgentPicked?: () => void;
  /** MSG-E fixes (C): a line under "No one matches" (a DM: where agents can be asked). */
  emptyHint?: string | null;
};

export function useComposerSuggest({ ref, value, onText, channelId, userId, canMentionChannel = false, initialTokens, activity, channelRule, agents = false, onAgentPicked, emptyHint = null }: SuggestOptions) {
  const listId = useId();
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [rows, setRows] = useState<MentionRow[]>([]);
  /** The query the rows answer (a row from an older query is never picked: MSG-B review, stale picks). */
  const [rowsFor, setRowsFor] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<Status>("loading");
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  const dismissed = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const tokens = useRef<MentionToken[]>(initialTokens ?? []);
  /** The text the tokens' positions refer to (MSG-E fixes A2): every change moves or drops them. */
  const tokensText = useRef(value);
  /** MSG-F (D1741 reused): what the box showed after each settled change, for the browser's undo and redo. */
  const history = useRef<BoxHistory | null>(null);
  history.current ??= startHistory({ text: value, tokens: tokens.current });
  /** While an IME composes, the tokens wait: the edit is settled once, at compositionend. */
  const composing = useRef(false);
  /** The selection before the last one seen (which way a caret moved into a mention). */
  const selection = useRef<{ start: number; end: number } | null>(null);
  /**
   * Brings the tokens up to the box's text. `typed` (a keystroke, a paste, a cut, a drop): a mention the
   * edit broke goes whole (mentionUnits' `settleEdit`), written back into the box; `undo` / `redo` (the
   * browser's history): the box's own history gives the tokens back; `write` (the emoji list, the format
   * bar, a draft): the tokens only move, as before. True when the box's text was changed here.
   */
  /** A removal made through the browser right after the edit that broke a mention: one undo (or redo) step takes both. */
  const paired = useRef<{ broken: string; settled: string } | null>(null);
  const syncTokens = useCallback((how: "typed" | "undo" | "redo" | "write" = "write") => {
    const element = ref.current;
    if (!element || composing.current || element.value === tokensText.current) return false;
    const caret = typeof document !== "undefined" && document.activeElement === element && element.selectionStart === element.selectionEnd ? element.selectionEnd : null;
    const before = { text: tokensText.current, tokens: tokens.current };
    let next: { text: string; tokens: MentionToken[]; caret: number | null };
    if (how === "undo" || how === "redo") {
      const step = settleHistory(history.current!, before, element.value, caret, how, standing);
      history.current = step.history;
      next = step.shown;
    } else {
      next = how === "write" ? { text: element.value, tokens: rebaseTokens(before.tokens, before.text, element.value, caret), caret: null } : settleEdit(before.text, before.tokens, element.value, caret, false, standing);
      history.current = recordHistory(history.current!, next);
    }
    tokens.current = next.tokens;
    tokensText.current = next.text;
    if (next.text === element.value) return false;
    // The rest of a broken mention goes, through the browser's editing when it can (D1604: Ctrl/⌘+Z then
    // brings it back, paired with the edit that broke it, see `paired`), else written here.
    const broken = element.value;
    const cut = textEdit(broken, next.text);
    if (how === "typed" && cut && editThroughBrowser(element, cut.start, cut.oldEnd, next.text.slice(cut.start, cut.newEnd))) paired.current = { broken, settled: next.text };
    else element.value = next.text;
    const at = Math.min(next.caret ?? next.text.length, next.text.length);
    element.setSelectionRange(at, at);
    return true;
  }, [ref]);
  // A programmatic write (the emoji list, the format bar) changes the box without a change event.
  useLayoutEffect(() => { syncTokens(); });
  const activityRef = useRef(activity);
  activityRef.current = activity;
  const ruleRef = useRef(channelRule);
  ruleRef.current = channelRule;
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  /** The agents the last answer offered (MSG-E: "Show all" expands them in place). */
  const offered = useRef<MentionableAgent[]>([]);

  const dismiss = () => {
    if (trigger === null) return;
    dismissed.current = trigger.start;
    setTrigger(null);
  };
  const emoji = useUncontrolledEmoji({ ref, value, onText, competingStart: trigger?.start ?? null, onDone: dismiss });
  const open = trigger !== null && channelId !== null && !emoji.open;
  const fresh = trigger !== null && rowsFor === trigger.query;
  /** Answered, and nothing to pick: Enter is the box's again (B4). */
  const empty = fresh && status !== "loading" && rows.length === 0;

  const read = useCallback((text: string) => {
    const element = ref.current;
    if (!element || !channelId || element.selectionStart !== element.selectionEnd) { setTrigger(null); return; }
    const found = findMentionTrigger(text, element.selectionStart);
    if (found && found.start === dismissed.current) { setTrigger(null); return; }
    // A mention already in the box ("@Priya Patel" with the caret after it) is not a new "@query" (as MentionTextarea, D1736).
    if (found && text === tokensText.current && standing(text, tokens.current).has(found.start)) { setTrigger(null); return; }
    if (!found) dismissed.current = null;
    // A query run on past a name (two spaces, a fourth word) closes the list at once (B4).
    if (found && mentionListCloses(found.query, null)) { dismissed.current = found.start; setTrigger(null); return; }
    setTrigger((current) => current && found && current.start === found.start && current.query === found.query ? current : found);
  }, [ref, channelId]);

  // The host cleared the box (a send) while the list was open: read it again, which closes the list.
  useLayoutEffect(() => {
    const element = ref.current;
    if (trigger && element && element.value.slice(trigger.start, element.selectionStart) !== `@${trigger.query}`) read(element.value);
  });

  // People for the query: at once from the cache, else a moment after the last keystroke.
  useEffect(() => {
    if (!trigger || !channelId) return undefined;
    const controller = new AbortController();
    const query = trigger.query.trim();
    const apply = (response: MentionableResponse) => {
      const rule = ruleRef.current;
      const allowed = response.canMentionChannel && (rule ? rule.allowed : true);
      offered.current = agentsRef.current ? response.agents ?? [] : [];
      const next = withAgents(orderMentionRows(mentionRows(response.people, allowed, query, allowed ? null : rule?.blocked ?? null), userId, activityRef.current?.() ?? new Map()),
        agentRows(offered.current, query, { taken: holdsAgent(ref.current?.value ?? "", tokens.current) }), query);
      if (mentionListCloses(trigger.query, next.length)) { dismissed.current = trigger.start; setTrigger(null); return; }
      setRows(next);
      setRowsFor(trigger.query);
      setActive(0);
      setStatus("ready");
    };
    const hit = cached(userId, channelId, query);
    if (hit) { apply(hit); return undefined; }
    setStatus("loading");
    const timer = window.setTimeout(() => {
      lookup(userId, channelId, query, controller.signal).then(apply, (reason) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setRowsFor(trigger.query);
        setStatus(errorCode(reason) === "RATE_LIMITED" ? "limited" : "error");
      });
    }, 90);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [trigger?.start, trigger?.query, channelId, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!trigger) { setRows([]); setRowsFor(null); setActive(0); setPlace(null); setStatus("loading"); } }, [trigger]);

  const measure = useCallback(() => {
    const element = ref.current;
    if (!element || !trigger) return;
    const base = popoverPlace(caretRect(element, trigger.start), { width: window.innerWidth, height: window.innerHeight }, listRef.current?.offsetHeight ?? 220);
    // MSG-E fixes (C): on a phone the list is as wide as the composer (agents' descriptions read in one or two lines, not 68 px rows).
    const box = window.innerWidth <= 760 ? (element.closest(".msg-composer-box") ?? element.parentElement)?.getBoundingClientRect() : null;
    setPlace(box && box.width > base.width ? { ...base, left: Math.round(box.left), width: Math.round(box.width) } : base);
  }, [trigger, ref]);
  useLayoutEffect(() => { if (open) measure(); }, [open, measure, rows.length, status]);
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, measure]);

  const pick = (row: MentionRow) => {
    const element = ref.current;
    if (!element || !trigger || !channelId) return;
    // A disabled `@channel` row only says why (review C B3); so does an agent row while the box holds one (MSG-E).
    if ((row.kind === "channel" || row.kind === "agent") && row.disabled) return;
    if (row.kind === "more") {
      // "Show all" agents: the list stays open, the agents expand in place.
      setRows((current) => withAgents(current.filter((item) => item.kind !== "agent" && item.kind !== "more"), agentRows(offered.current, trigger.query, { all: true, taken: holdsAgent(element.value, tokens.current) }), trigger.query));
      return;
    }
    if (row.kind === "agent") onAgentPicked?.();
    syncTokens();
    const next = insertMentionRow(element.value, trigger, element.selectionStart, row, channelId);
    tokens.current = tokensAfterPick(tokens.current, element.value, element.selectionStart, next);
    tokensText.current = next.text;
    history.current = recordHistory(history.current!, { text: next.text, tokens: tokens.current });
    // "@Name " is itself an "@query" the caret follows: the list stays closed for this "@".
    dismissed.current = trigger.start;
    setTrigger(null);
    emoji.write(next.text);
    element.focus({ preventScroll: true });
    element.setSelectionRange(next.caret, next.caret);
  };

  /** First in the host's onKeyDown: true when a list took the key; the host must then do nothing. */
  const keyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (emoji.keyDown(event)) return true;
    if (!open && !event.nativeEvent.isComposing && !event.metaKey && !event.shiftKey && (event.key === "Backspace" || event.key === "Delete")) {
      // MSG-F (D1736 reused): Backspace right after a whole mention (Delete right before one) takes it as one
      // undoable step; so does a word deletion there (Ctrl/Alt+Backspace), not just the name's last word.
      const element = event.currentTarget;
      syncTokens();
      const unit = unitAtCaret(element.value, tokens.current, element.selectionStart, element.selectionEnd, event.key, standing);
      if (unit) {
        const before = element.value;
        // Through the browser's editing (its input event settles the tokens and tells the host), else written here.
        if (!editThroughBrowser(element, unit[0], unit[1], "") && element.value === before) {
          element.value = before.slice(0, unit[0]) + before.slice(unit[1]);
          element.setSelectionRange(unit[0], unit[0]);
          syncTokens("typed");
          onText(element.value);
        }
        event.preventDefault();
        return true;
      }
    }
    if (!open || event.nativeEvent.isComposing) return false;
    const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
    if (!action) return false;
    if (action === "pick" && (!rows.length || !fresh)) {
      // Nothing to pick (nobody matches, or it failed): the list closes and Enter does what it does in
      // the box (send). Still looking (or the rows answer an older query): Enter waits; Tab moves on.
      if (event.key !== "Enter") return false;
      if (empty) { dismiss(); return false; }
      event.preventDefault();
      return true;
    }
    event.preventDefault();
    event.stopPropagation();
    if (action === "down") setActive((index) => moveRow(rows.length, index, 1));
    else if (action === "up") setActive((index) => moveRow(rows.length, index, -1));
    else if (action === "pick") pick(rows[Math.min(active, rows.length - 1)]!);
    else dismiss();
    return true;
  };

  /** MSG-F: the caret never rests inside a mention, and a selection takes whole ones. */
  const snap = (element: HTMLTextAreaElement) => {
    if (!composing.current && tokens.current.length && element.value === tokensText.current) {
      const [start, end] = snapSelection(element.value, tokens.current, element.selectionStart, element.selectionEnd, selection.current, standing);
      if (start !== element.selectionStart || end !== element.selectionEnd) element.setSelectionRange(start, end, element.selectionDirection);
    }
    selection.current = { start: element.selectionStart, end: element.selectionEnd };
  };
  const snapRef = useRef(snap);
  snapRef.current = snap;
  /** A pointer pressed in the box: the selection is snapped when it lifts, never under a drag. */
  const pressed = useRef(false);
  // D1604: also every selection change React does not report (a click inside a selected mention collapses
  // the selection after the mouseup; a tap on a phone).
  useEffect(() => {
    const onChange = () => { const element = ref.current; if (element && !pressed.current && document.activeElement === element) snapRef.current(element); };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  }, [ref]);
  const lifted = (event: { currentTarget: HTMLTextAreaElement }) => {
    const element = event.currentTarget;
    pressed.current = false;
    window.setTimeout(() => { if (document.activeElement === element) snapRef.current(element); }, 0);
  };
  const optionId = (index: number) => `${listId}-option-${index}`;
  const shownRows = fresh ? rows : [];
  const list = open && typeof document !== "undefined" ? createPortal(
    <div ref={listRef} className="mention-popover msg-mention-popover" style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden" }}>
      <div className="mention-list" id={listId} role="listbox" aria-label="People to mention">
        {shownRows.map((row, index) => {
          const selected = index === Math.min(active, shownRows.length - 1);
          const common = {
            id: optionId(index), role: "option", "aria-selected": selected,
            // mousedown, not click: the textarea keeps its focus and caret.
            onMouseDown: (event: React.MouseEvent) => { event.preventDefault(); pick(row); },
            onMouseMove: () => { if (!selected) setActive(index); }
          } as const;
          if (row.kind === "more") return <div key="@more" {...common} className={`mention-option msg-mention-option msg-mention-more${selected ? " is-active" : ""}`}><span className="mention-option-name">Show all {row.count} agents</span></div>;
          if (row.kind === "agent") {
            const agent = row.agent;
            return <Fragment key={`agent:${agent.id}`}>{index === 0 || shownRows[index - 1]!.kind !== "agent" ? <p className="msg-mention-group" aria-hidden="true">Agents</p> : null}
            <div {...common} aria-label={`${agent.name}, AI agent${row.disabled ? `, ${row.disabled}` : agent.description ? `, ${agent.description}` : ""}`} aria-disabled={row.disabled ? true : undefined} className={`mention-option msg-mention-option msg-mention-agent${selected ? " is-active" : ""}${row.disabled ? " msg-mention-disabled" : ""}`}>
              <AgentAvatar icon={agent.icon} color={agent.color} className="mention-avatar" />
              <span className="mention-option-text"><span className="mention-option-name msg-agent-name"><span>{agent.name}</span><span className="msg-ai-badge" aria-hidden="true">AI</span></span><small>{row.disabled ?? agent.description}</small></span>
            </div></Fragment>;
          }
          if (row.kind === "channel") return <div key="@channel" {...common} aria-disabled={row.disabled ? true : undefined} className={`mention-option msg-mention-option${selected ? " is-active" : ""}${row.disabled ? " msg-mention-disabled" : ""}`}>
            <span className="mention-avatar msg-mention-channel-icon" aria-hidden="true"><Megaphone /></span>
            <span className="mention-option-text"><span className="mention-option-name">@channel</span><small>{row.disabled ?? "Notify everyone here"}</small></span>
          </div>;
          const person = row.person;
          return <div key={person.id} {...common} className={`mention-option msg-mention-option${selected ? " is-active" : ""}${person.member ? "" : " msg-not-member"}`}
            title={person.member ? undefined : `${person.name} is not in this channel: they will not be notified.`}>
            <Avatar className="mention-avatar" name={person.name} url={person.avatarUrl} />
            <span className="mention-option-text">
              <span className="mention-option-name">{person.name}{person.id === userId ? " (you)" : ""}</span>
              {!person.member && <small>Not in this channel</small>}
            </span>
          </div>;
        })}
        {!shownRows.length && <p className="mention-empty" role="status">{!fresh || status === "loading" ? "Looking…" : status === "limited" ? "Slow down a little, then type again." : status === "error" ? "Couldn't load people." : "No one matches"}</p>}
        {!shownRows.length && fresh && status === "ready" && emptyHint && <p className="mention-empty msg-mention-hint">{emptyHint}</p>}
      </div>
    </div>, document.body) : null;

  /** The box's text as it is sent or saved (D1545): picked `@Name`s, a typed `@channel` you may use, and resolved full names, in the stored syntax. */
  const stored = (text: string) => {
    syncTokens();
    return channelId === null ? text : storedStanding(text, tokens.current, { channelId, canMentionChannel, known: knownNames.get(`${userId}:${channelId}`) });
  };

  return {
    /** Either list is open and has something to pick or is still looking: Enter belongs to it. */
    open: (open && !empty) || emoji.open,
    keyDown,
    write: emoji.write,
    stored,
    /** The box was cleared (a send) or loaded with other text (a draft): its tokens, for the text it holds now. */
    // A cleared box (a send) forgets the dismissed "@" too: a new "@" at the start opens the list again.
    setTokens: (next: MentionToken[]) => {
      tokens.current = next;
      tokensText.current = ref.current?.value ?? "";
      history.current = startHistory({ text: tokensText.current, tokens: next }, history.current?.names);
      dismissed.current = null;
    },
    /** MSG-E fixes (C): an agent picked here still stands whole in the box (the first-use note shows only then). */
    holdsAgent: holdsAgent(value, tokens.current),
    list: <>{emoji.list}{list}</>,
    props: {
      ...emoji.props,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
        const native = event.nativeEvent as InputEvent | undefined;
        if (native?.isComposing) composing.current = true;
        const kind = native?.inputType ?? "";
        // An undo (redo) that brought back the text between an edit and the removal it caused takes the other step too.
        const pair = paired.current;
        if (pair && (kind === "historyUndo" ? event.target.value === pair.broken && tokensText.current === pair.settled : kind === "historyRedo" && event.target.value === pair.broken)) {
          tokensText.current = pair.broken;
          try { if ((document as Document & { execCommand(command: string): boolean }).execCommand(kind === "historyUndo" ? "undo" : "redo")) return; } catch { /* settled below */ }
          tokensText.current = pair.settled;
        }
        syncTokens(emoji.writing.current ? "write" : kind === "historyUndo" ? "undo" : kind === "historyRedo" ? "redo" : "typed");
        if (emoji.writing.current) return;
        emoji.props.onChange(event);
        read(event.target.value);
      },
      onCompositionStart: () => { syncTokens(); composing.current = true; },
      onCompositionEnd: (event: { currentTarget: HTMLTextAreaElement }) => {
        composing.current = false;
        // Settled once (a mention the composition broke goes whole); the host's mirror follows the box.
        if (syncTokens("typed")) onText(event.currentTarget.value);
      },
      onSelect: (event: { currentTarget: HTMLTextAreaElement }) => {
        const element = event.currentTarget;
        snap(element);
        emoji.props.onSelect(event);
        read(element.value);
      },
      onBlur: () => { emoji.props.onBlur(); setTrigger(null); },
      onPointerDown: () => { pressed.current = true; },
      onPointerUp: lifted,
      onTouchEnd: lifted,
      "aria-controls": emoji.open ? emoji.props["aria-controls"] : open ? listId : undefined,
      "aria-activedescendant": emoji.open ? emoji.props["aria-activedescendant"] : open && shownRows.length ? optionId(Math.min(active, shownRows.length - 1)) : undefined,
      "aria-expanded": emoji.open || open ? true : undefined
    }
  };
}
