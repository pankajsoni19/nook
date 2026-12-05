import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Megaphone } from "lucide-react";
import type { MentionableResponse } from "../../shared/messages";
import { Avatar } from "../ui/Avatar";
import { caretRect, popoverPlace } from "../ui/caretPopover";
import { closesOnSpace, findMentionTrigger, mentionKeyAction, type MentionTrigger } from "../ui/mentions/mentionModel";
import { seedMentionAvatars } from "../ui/mentions/mentionAvatars";
import "../ui/mentions/mentions.css";
import { errorCode, mentionable } from "./api";
import { insertMentionRow, mentionRows, moveRow, type MentionRow } from "./messageMentionsModel";
import { useUncontrolledEmoji } from "./useComposerEmoji";

/**
 * The @ list and the `:` list on Messages' UNCONTROLLED textareas (the composer, the thread composer,
 * the inline edit; D1530, docs/plan/MESSAGES.md §7.3). Same rules as the emoji list: the list takes the
 * keys first (↑/↓ move, Enter or Tab pick and never send, Escape closes the list only), and when both
 * could open, the trigger nearer the caret wins (as MentionTextarea does). People come from the
 * conversation's `/mentionable` (members first, people not in it marked, `@channel` when you may), and
 * a pick writes the shipped syntax straight into the textarea.
 */

const CACHE_MS = 30_000;
const cache = new Map<string, { at: number; response: MentionableResponse }>();
/** Tests: forget cached lists. */
export const resetMentionableCache = () => cache.clear();

async function lookup(channelId: string, q: string, signal: AbortSignal): Promise<MentionableResponse> {
  const key = `${channelId}:${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.response;
  const response = await mentionable(channelId, q, signal);
  seedMentionAvatars(response.people);
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), response });
  return response;
}

type Status = "loading" | "ready" | "error" | "limited";

export function useComposerSuggest({ ref, value, onText, channelId }: { ref: RefObject<HTMLTextAreaElement | null>; value: string; onText: (text: string) => void; channelId: string | null }) {
  const listId = useId();
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [rows, setRows] = useState<MentionRow[]>([]);
  const [active, setActive] = useState(0);
  const [status, setStatus] = useState<Status>("loading");
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  const dismissed = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const dismiss = () => {
    if (trigger === null) return;
    dismissed.current = trigger.start;
    setTrigger(null);
  };
  const emoji = useUncontrolledEmoji({ ref, value, onText, competingStart: trigger?.start ?? null, onDone: dismiss });
  const open = trigger !== null && channelId !== null && !emoji.open;

  const read = useCallback((text: string) => {
    const element = ref.current;
    if (!element || !channelId || element.selectionStart !== element.selectionEnd) { setTrigger(null); return; }
    const found = findMentionTrigger(text, element.selectionStart);
    if (found && found.start === dismissed.current) { setTrigger(null); return; }
    if (!found) dismissed.current = null;
    setTrigger((current) => current && found && current.start === found.start && current.query === found.query ? current : found);
  }, [ref, channelId]);

  // The host cleared the box (a send) while the list was open: read it again, which closes the list.
  useLayoutEffect(() => {
    const element = ref.current;
    if (trigger && element && element.value.slice(trigger.start, element.selectionStart) !== `@${trigger.query}`) read(element.value);
  });

  // People for the query, a moment after the last keystroke (cached per conversation and query).
  useEffect(() => {
    if (!trigger || !channelId) return undefined;
    const controller = new AbortController();
    setStatus((current) => current === "ready" ? current : "loading");
    const query = trigger.query.trim();
    const timer = window.setTimeout(() => {
      lookup(channelId, query, controller.signal).then((response) => {
        const next = mentionRows(response.people, response.canMentionChannel, query);
        if (closesOnSpace(trigger.query, next.length)) { dismissed.current = trigger.start; setTrigger(null); return; }
        setRows(next);
        setActive(0);
        setStatus("ready");
      }, (reason) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setStatus(errorCode(reason) === "RATE_LIMITED" ? "limited" : "error");
      });
    }, 90);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [trigger?.start, trigger?.query, channelId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!trigger) { setRows([]); setActive(0); setPlace(null); setStatus("loading"); } }, [trigger]);

  const measure = useCallback(() => {
    const element = ref.current;
    if (!element || !trigger) return;
    setPlace(popoverPlace(caretRect(element, trigger.start), { width: window.innerWidth, height: window.innerHeight }, listRef.current?.offsetHeight ?? 220));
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
    const next = insertMentionRow(element.value, trigger, element.selectionStart, row, channelId);
    setTrigger(null);
    emoji.write(next.text);
    element.focus({ preventScroll: true });
    element.setSelectionRange(next.caret, next.caret);
  };

  /** First in the host's onKeyDown: true when a list took the key; the host must then do nothing. */
  const keyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (emoji.keyDown(event)) return true;
    if (!open || event.nativeEvent.isComposing) return false;
    const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
    if (!action) return false;
    if (action === "pick" && !rows.length) {
      // Nothing to pick yet (still looking, nobody matches): Enter never sends while the list is open; Tab moves on.
      if (event.key !== "Enter") return false;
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

  const optionId = (index: number) => `${listId}-option-${index}`;
  const list = open && typeof document !== "undefined" ? createPortal(
    <div ref={listRef} className="mention-popover msg-mention-popover" style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden" }}>
      <div className="mention-list" id={listId} role="listbox" aria-label="People to mention">
        {rows.map((row, index) => {
          const selected = index === Math.min(active, rows.length - 1);
          const common = {
            id: optionId(index), role: "option", "aria-selected": selected,
            // mousedown, not click: the textarea keeps its focus and caret.
            onMouseDown: (event: React.MouseEvent) => { event.preventDefault(); pick(row); },
            onMouseMove: () => { if (!selected) setActive(index); }
          } as const;
          if (row.kind === "channel") return <div key="@channel" {...common} className={`mention-option msg-mention-option${selected ? " is-active" : ""}`}>
            <span className="mention-avatar msg-mention-channel-icon" aria-hidden="true"><Megaphone /></span>
            <span className="mention-option-text"><span className="mention-option-name">@channel</span><small>Notify everyone here</small></span>
          </div>;
          const person = row.person;
          return <div key={person.id} {...common} className={`mention-option msg-mention-option${selected ? " is-active" : ""}${person.member ? "" : " msg-not-member"}`}
            title={person.member ? undefined : `${person.name} is not in this channel: they will not be notified.`}>
            <Avatar className="mention-avatar" name={person.name} url={person.avatarUrl} />
            <span className="mention-option-text">
              <span className="mention-option-name">{person.name}</span>
              {!person.member && <small>Not in this channel</small>}
            </span>
          </div>;
        })}
        {!rows.length && <p className="mention-empty" role="status">{status === "loading" ? "Looking…" : status === "limited" ? "Slow down a little, then type again." : status === "error" ? "Couldn't load people." : "No one matches"}</p>}
      </div>
    </div>, document.body) : null;

  return {
    /** Either list is open: Enter belongs to it. */
    open: open || emoji.open,
    keyDown,
    write: emoji.write,
    list: <>{emoji.list}{list}</>,
    props: {
      ...emoji.props,
      onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { emoji.props.onChange(event); read(event.target.value); },
      onSelect: (event: { currentTarget: HTMLTextAreaElement }) => { emoji.props.onSelect(event); read(event.currentTarget.value); },
      onBlur: () => { emoji.props.onBlur(); setTrigger(null); },
      "aria-controls": emoji.open ? emoji.props["aria-controls"] : open ? listId : undefined,
      "aria-activedescendant": emoji.open ? emoji.props["aria-activedescendant"] : open && rows.length ? optionId(Math.min(active, rows.length - 1)) : undefined,
      "aria-expanded": emoji.open || open ? true : undefined
    }
  };
}
