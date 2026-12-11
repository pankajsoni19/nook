import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ChangeEvent, type CompositionEvent, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { createPortal } from "react-dom";
import type { MentionCandidate } from "../../../shared/itemActivity";
import { closesOnSpace, findMentionTrigger, firstSelectable, insertMention, mentionKeyAction, moveSelection, type MentionTrigger } from "./mentionModel";
import { mentionablePeople, type MentionTarget } from "./mentionsApi";
import { MentionList, mentionOptionId } from "./Mentions";
import { caretRect, popoverPlace, type KeepClear } from "../caretPopover";
import { useEmojiTextarea } from "../emojiTextarea";
import { liveTokens, tokensAfterPick, type MentionToken } from "./mentionTokensModel";
import { editThroughBrowser, recordHistory, settleEdit, settleHistory, showStored as showStoredText, startHistory, storeShown, unitAtCaret, type BoxHistory } from "./mentionUnits";

/**
 * A `<textarea>` with the @mention picker (docs/plan/MENTIONS.md §3, D1321): typing "@" after a space
 * (or at the start) lists people who can read `target`, and picking one writes `@[Name](user:<id>)`.
 * ↑/↓ move, Enter or Tab pick, Escape closes the list only (the dialog behind it stays open, since the
 * key is marked handled), and the mouse works. Without a `target` it has no @mention picker.
 *
 * Every instance also has the emoji `:shortcode` list and `:name:` conversion (useEmojiTextarea,
 * docs/plan/EMOJI.md D1408); when both could open, the trigger nearer the caret wins.
 *
 * With `friendlyMentions` (D1733, the card comment boxes) the box shows "@Name" as Messages' composer
 * does, and `value` / `onValueChange` stay the stored text: each name picked (or opened from the
 * stored text) is a token bound to its place (Messages' pure model, src/ui/mentions/mentionTokensModel.ts),
 * moved by every edit. On every change the box's text is turned back into the stored syntax,
 * `@[Name](user:<id>)`, the same as a pick wrote before. D1736 (./mentionUnits): a mention is one unit,
 * so an edit that breaks it (Backspace or Delete into it, a cut over part of it, typing inside its name)
 * removes the whole "@Name" and keeps what was typed; stored text whose mention would not come back
 * exactly is shown in its stored form there, so an unedited comment saves exactly as it was.
 *
 * A pick (and a Backspace/Delete of a whole mention) goes through the browser's own editing where it
 * can, so Ctrl/⌘+Z undoes it as one step. The browser's undo and redo bring text back, never tokens, so
 * the box keeps its own history of what it showed (D1741): a step back to text it showed before gets
 * that text's mentions back, and a picked name the step brings back without one is removed (D1736).
 * While an IME composes, the box only follows the text; the edit is settled at compositionend.
 */

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  target: MentionTarget | null;
  /** The item's kind word for people who cannot read it ("Can't see this card"). */
  noun?: string;
  /** Show picked people as "@Name" in the box while `value` keeps the stored syntax (D1733). */
  friendlyMentions?: boolean;
  /** Opt-in: a band the list must not cover (the box's Send row), measured when the list is placed. */
  keepClear?: () => KeepClear | null;
};

/** What a friendly box shows for a stored text, its tokens, and the stored text it stands for. */
type Shown = { text: string; tokens: MentionToken[]; stored: string };
const showStored = (stored: string): Shown => ({ ...showStoredText(stored), stored });

// The caret helpers live in ../caretPopover (shared with the emoji list); re-exported for older imports.
export { caretRect, popoverPlace } from "../caretPopover";

export const MentionTextarea = forwardRef<HTMLTextAreaElement, Props>(function MentionTextarea({ value: storedValue, onValueChange: onStoredChange, target, noun = "item", friendlyMentions = false, keepClear, onKeyDown, onSelect, onBlur, onCompositionEnd, ...rest }, forwarded) {
  // D1733: a friendly box keeps what it shows apart from the stored value; a new stored value from
  // the host (cleared after posting, a draft restored, another comment opened) is shown afresh.
  const [shownState, setShown] = useState<Shown>(() => showStored(storedValue));
  // D1741: what the box showed after each settled change, for the browser's undo and redo.
  const history = useRef<BoxHistory | null>(null);
  history.current ??= startHistory(shownState);
  let shown = shownState;
  if (friendlyMentions && storedValue !== shownState.stored) {
    shown = showStored(storedValue);
    setShown(shown);
    history.current = startHistory(shown, history.current.names);
  }
  const value = friendlyMentions ? shown.text : storedValue;
  // A pick written through the browser's editing: its text and tokens, for the input event it fires.
  const pendingPick = useRef<{ text: string; tokens: MentionToken[] } | null>(null);
  // While an IME composes: what the box showed when it began (settled at compositionend).
  const composeBase = useRef<{ text: string; tokens: MentionToken[] } | null>(null);
  // Where the caret goes after a mention was removed as a unit (set once React wrote the text).
  const caretAfter = useRef<number | null>(null);
  /** Shows a settled box, records it in the box's history (unless it came from there), and tells the host. */
  const settled = (next: { text: string; tokens: MentionToken[]; caret?: number | null }, record = true) => {
    const stored = storeShown(next.text, next.tokens);
    if (next.caret !== undefined && next.caret !== null) caretAfter.current = next.caret;
    setShown({ text: next.text, tokens: next.tokens, stored });
    if (record) history.current = recordHistory(history.current!, next);
    onStoredChange(stored);
  };
  const caretIn = (text: string) => {
    const element = ref.current;
    return element && element.selectionStart === element.selectionEnd && element.value === text ? element.selectionEnd : null;
  };
  const onValueChange = (text: string, event?: ChangeEvent<HTMLTextAreaElement>) => {
    if (!friendlyMentions) { onStoredChange(text); return; }
    // This change's own input type (an undo or redo of the browser's history) and IME state.
    const native = event?.nativeEvent as InputEvent | undefined;
    const kind = native?.inputType ?? "";
    if (native?.isComposing) {
      composeBase.current ??= { text: shown.text, tokens: shown.tokens };
      setShown({ ...shown, text });
      return;
    }
    const base = composeBase.current ?? shown;
    composeBase.current = null;
    const picked = pendingPick.current;
    pendingPick.current = null;
    if (picked && picked.text === text) { settled(picked); return; }
    const caret = caretIn(text);
    if (kind === "historyUndo" || kind === "historyRedo") {
      const step = settleHistory(history.current!, base, text, caret, kind === "historyUndo" ? "undo" : "redo");
      history.current = step.history;
      // D1748: the browser selects the text an undo brings back, so the next key would replace it
      // (the restored mention included): the caret goes to the end of that selection instead.
      const element = ref.current;
      const end = step.shown.caret ?? (element && element.value === step.shown.text ? element.selectionEnd : null);
      settled({ ...step.shown, caret: end }, false);
      return;
    }
    settled(settleEdit(base.text, base.tokens, text, caret));
  };
  /** An IME composition ended: settled as one edit, from what the box showed when it began. */
  const compositionEnd = (event: CompositionEvent<HTMLTextAreaElement>) => {
    onCompositionEnd?.(event);
    const base = composeBase.current;
    if (!friendlyMentions || !base) return;
    composeBase.current = null;
    const text = event.currentTarget.value;
    settled(settleEdit(base.text, base.tokens, text, caretIn(text)));
  };
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (caretAfter.current === null || !element) return;
    const caret = Math.min(caretAfter.current, element.value.length);
    caretAfter.current = null;
    element.setSelectionRange(caret, caret);
  });
  useImperativeHandle(forwarded, () => ref.current!, []);
  const listId = useId();
  const [trigger, setTrigger] = useState<MentionTrigger | null>(null);
  const [people, setPeople] = useState<MentionCandidate[]>([]);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number; width: number } | null>(null);
  // An "@" the person closed with Escape (or that matched nobody) stays closed until they type a new one.
  const dismissed = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const mentionTrigger = target !== null && trigger !== null;
  /** The open "@" query stays closed (until a new "@"): after an emoji went in, or Escape on the emoji list over it (review R5). */
  const dismissMention = () => {
    if (trigger === null) return;
    dismissed.current = trigger.start;
    setTrigger(null);
  };
  const emoji = useEmojiTextarea({ ref, value, onValueChange, competingStart: mentionTrigger ? trigger.start : null, onDone: dismissMention });
  const open = mentionTrigger && !emoji.open;

  const readTrigger = useCallback((text: string) => {
    const element = ref.current;
    if (!element || !target || element.selectionStart !== element.selectionEnd) { setTrigger(null); return; }
    const found = findMentionTrigger(text, element.selectionStart);
    if (found && found.start === dismissed.current) { setTrigger(null); return; }
    // A name already picked ("@Priya Patel " with the caret after it) is not a new "@query".
    if (found && friendlyMentions && liveTokens(text, shown.tokens).has(found.start)) { setTrigger(null); return; }
    if (!found) dismissed.current = null;
    setTrigger((current) => current && found && current.start === found.start && current.query === found.query ? current : found);
  }, [target, friendlyMentions, shown.tokens]);

  // People for the query, a moment after the last keystroke.
  useEffect(() => {
    if (!open || !target) return undefined;
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      mentionablePeople(target, trigger.query.trim(), controller.signal).then((found) => {
        if (closesOnSpace(trigger.query, found.length)) {
          dismissed.current = trigger.start;
          setTrigger(null);
          return;
        }
        setPeople(found);
        setActive(firstSelectable(found));
        setLoading(false);
      }, () => { if (!controller.signal.aborted) { setPeople([]); setLoading(false); } });
    }, 120);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [open, target, trigger?.start, trigger?.query]);

  useEffect(() => { if (!open) { setPeople([]); setActive(-1); setPlace(null); } }, [open]);

  const measure = useCallback(() => {
    const element = ref.current;
    if (!element || !trigger) return;
    const caret = caretRect(element, trigger.start);
    setPlace(popoverPlace(caret, { width: window.innerWidth, height: window.innerHeight }, listRef.current?.offsetHeight ?? 200, keepClear?.() ?? null));
  }, [trigger, keepClear]);
  useLayoutEffect(() => { if (open) measure(); }, [open, measure, people.length]);
  useEffect(() => {
    if (!open) return undefined;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [open, measure]);

  const pick = (person: MentionCandidate) => {
    const element = ref.current;
    if (!element || !trigger || !person.canRead) return;
    if (friendlyMentions) {
      // "@Name " in the box, a token for its place, and the stored syntax for the host (D1733).
      const name = `@${person.displayName.replace(/[\n\r]+/g, " ").trim()}`;
      const after = value.slice(element.selectionStart);
      const insert = after.startsWith(" ") ? name : `${name} `;
      const text = `${value.slice(0, trigger.start)}${insert}${after}`;
      const token: MentionToken = { text: name, kind: "user", id: person.id.toLowerCase(), at: trigger.start };
      const tokens = tokensAfterPick(shown.tokens, value, element.selectionStart, { text, token });
      const caret = trigger.start + insert.length + (after.startsWith(" ") ? 1 : 0);
      dismissed.current = trigger.start;
      setTrigger(null);
      // Through the browser's editing (one Ctrl/⌘+Z takes the pick back), else written here.
      pendingPick.current = { text, tokens };
      if (!editThroughBrowser(element, trigger.start, element.selectionStart, insert)) {
        pendingPick.current = null;
        settled({ text, tokens });
      }
      requestAnimationFrame(() => { element.focus(); element.setSelectionRange(caret, caret); });
      return;
    }
    const next = insertMention(value, trigger, element.selectionStart, person);
    const keptAfter = value.length - element.selectionStart;
    if (!editThroughBrowser(element, trigger.start, element.selectionStart, next.text.slice(trigger.start, next.text.length - keptAfter))) onValueChange(next.text);
    setTrigger(null);
    // After React writes the new value.
    requestAnimationFrame(() => { element.focus(); element.setSelectionRange(next.caret, next.caret); });
  };

  // Runs when the emoji list did not take the key (emoji.bind).
  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (open && !event.nativeEvent.isComposing) {
      const action = mentionKeyAction(event.key, { shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey });
      const handled = action === "close" || action === "down" || action === "up" || (action === "pick" && active >= 0);
      if (handled) {
        event.preventDefault();
        event.stopPropagation();
        if (action === "down") setActive(moveSelection(people, active, 1));
        else if (action === "up") setActive(moveSelection(people, active, -1));
        else if (action === "pick") pick(people[active]!);
        else { dismissed.current = trigger.start; setTrigger(null); }
        return;
      }
    }
    // D1736: Backspace right after a whole mention (Delete right before one) takes it as one undoable step.
    if (friendlyMentions && !event.nativeEvent.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      const element = event.currentTarget;
      const unit = unitAtCaret(element.value, shown.tokens, element.selectionStart, element.selectionEnd, event.key);
      if (unit) {
        const before = element.value;
        // Done (or the text changed at all) through the browser's editing: the key must not delete again.
        if (editThroughBrowser(element, unit[0], unit[1], "") || element.value !== before) { event.preventDefault(); return; }
      }
    }
    onKeyDown?.(event);
  };

  const bound = emoji.bind({
    onChange: (text) => readTrigger(text),
    onSelect: (event) => { readTrigger(event.currentTarget.value); onSelect?.(event); },
    onKeyDown: keyDown,
    onBlur: (event) => { setTrigger(null); onBlur?.(event); }
  });
  return <>
    <textarea {...rest} {...bound} onCompositionEnd={compositionEnd}
      aria-controls={emoji.open ? emoji.listId : open ? listId : undefined}
      aria-activedescendant={emoji.open ? emoji.activeId : open && active >= 0 ? mentionOptionId(listId, active) : undefined}
      aria-expanded={emoji.open || open ? true : undefined} />
    {emoji.list}
    {open && createPortal(<div ref={listRef} className="mention-popover" style={place ? { left: place.left, top: place.top, width: place.width } : { visibility: "hidden" }}>
      <MentionList id={listId} people={people} active={active} loading={loading} noun={noun} onPick={pick} onActive={setActive} />
    </div>, document.body)}
  </>;
});
