import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { SendHorizontal, SmilePlus } from "lucide-react";
import { MESSAGE_LIMITS } from "../../shared/messages";
import { EmojiPickerPanel } from "../ui/EmojiPicker";
import { useSheet } from "../ui/Listbox";
import { composerHint, composerKeyAction, insertAt, isTouchDevice, readDraft, sendableText, writeDraft, type ComposerAction, type DraftScope } from "./composerModel";
import { grow } from "./MessageRow";
import { beginSend } from "./perf";

/**
 * The composer (docs/plan/MESSAGES.md §5.6 "Composer", D1514): an auto-growing textarea in a bordered
 * box, the emoji picker, a yellow Send, and a hint line of fixed height. The keys are composerModel's;
 * the draft is kept per channel and per thread on this device, saved as you type.
 */

type ComposerProps = {
  scope: DraftScope;
  label: string;
  placeholder: string;
  onSend: (text: string, options: { broadcast: boolean }) => void;
  /** Up in an empty composer: edit your last message (true when there was one). */
  onEditLast?: () => boolean;
  onEscape?: () => void;
  onNavigate?: (action: ComposerAction) => void;
  /** A thread composer's "Also send to #channel". */
  broadcastTo?: string | null;
  autoFocus?: boolean;
};

const DRAFT_SAVE_MS = 250;

export function Composer({ scope, label, placeholder, onSend, onEditLast, onEscape, onNavigate, broadcastTo, autoFocus = false }: ComposerProps) {
  const [initial] = useState(() => readDraft(scope));
  const [value, setValue] = useState(initial);
  const [broadcast, setBroadcast] = useState(false);
  const [picking, setPicking] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const emojiRef = useRef<HTMLButtonElement>(null);
  const pickerRoot = useRef<HTMLDivElement>(null);
  const saveTimer = useRef<number | null>(null);
  const sheet = useSheet("auto");
  const touch = isTouchDevice();
  const scopeKey = `${scope.channelId}:${scope.threadRootId ?? ""}`;
  const valueRef = useRef(value);
  valueRef.current = value;

  // Another channel or thread: its own draft.
  const loadedScope = useRef(scopeKey);
  useEffect(() => {
    if (loadedScope.current === scopeKey) return;
    loadedScope.current = scopeKey;
    const draft = readDraft(scope);
    if (textRef.current) textRef.current.value = draft;
    setValue(draft);
    setBroadcast(false);
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // An empty box rests at one line (CSS): a long placeholder that wraps must not make it taller (QA 390).
  useEffect(() => {
    const element = textRef.current;
    if (!element) return;
    if (value === "") element.style.height = "";
    else grow(element, maxHeight(), 0);
  }, [value]);
  useEffect(() => { if (autoFocus && !touch) textRef.current?.focus({ preventScroll: true }); }, [autoFocus, scopeKey, touch]);
  // The draft is saved as you type, and once more when the composer goes (a channel switch).
  useEffect(() => () => {
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    writeDraft(scope, valueRef.current);
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: string) => {
    setValue(next);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; writeDraft(scope, next); }, DRAFT_SAVE_MS);
  };

  const send = () => {
    const text = sendableText(value);
    if (text === null) return;
    beginSend();
    onSend(text, { broadcast: Boolean(broadcastTo) && broadcast });
    if (textRef.current) textRef.current.value = "";
    setValue("");
    valueRef.current = "";
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    writeDraft(scope, "");
    textRef.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    const action = composerKeyAction({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, { touch, empty: value.length === 0 });
    if (!action) return;
    if (action === "send") { event.preventDefault(); send(); return; }
    if (action === "edit-last") { if (onEditLast?.()) event.preventDefault(); return; }
    if (action === "escape") {
      if (!onEscape) return;
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    event.preventDefault();
    onNavigate?.(action);
  };

  const insertEmoji = (glyph: string) => {
    const element = textRef.current;
    const { value: next, caret } = insertAt(value, element?.selectionStart ?? value.length, element?.selectionEnd ?? value.length, glyph);
    if (element) element.value = next;
    change(next);
    requestAnimationFrame(() => { element?.focus(); element?.setSelectionRange(caret, caret); });
  };

  const sendable = sendableText(value) !== null;
  return <div className="msg-composer">
    <div className="msg-composer-box">
      {/*
        Uncontrolled on purpose: React keeps a controlled textarea's defaultValue (its child text) in step
        with every keystroke, and a text node changing under the shell's :has() rules restyled the whole
        page on each key (40-70 ms with 450 rows mounted; QA trace). The state mirrors the box for Send and the hint.
      */}
      <textarea ref={textRef} className="msg-composer-input" defaultValue={initial} rows={1} aria-label={label} placeholder={placeholder}
        enterKeyHint={touch ? "enter" : "send"} onChange={(event) => change(event.target.value)} onKeyDown={onKeyDown} />
      <div ref={pickerRoot} className="msg-composer-tools">
        <button ref={emojiRef} type="button" className="msg-composer-tool" aria-label="Insert emoji" title="Insert emoji" aria-haspopup="dialog" aria-expanded={picking} onClick={() => setPicking((open) => !open)}><SmilePlus /></button>
        {picking && <EmojiPickerPanel value="" sheet={sheet} anchorRef={emojiRef} containerRef={pickerRoot} title="Insert emoji" onPick={insertEmoji} onClose={() => setPicking(false)} />}
        <button type="button" className="msg-send" onClick={send} disabled={!sendable} aria-label="Send message"><SendHorizontal aria-hidden="true" /><span>Send</span></button>
      </div>
    </div>
    <div className="msg-composer-foot">
      {broadcastTo && <label className="msg-broadcast"><input type="checkbox" checked={broadcast} onChange={(event) => setBroadcast(event.target.checked)} />Also send to #{broadcastTo}</label>}
      {/* The thread pane is narrow: next to "Also send to #channel" the hint shows only when it matters (over the limit). */}
      {(!broadcastTo || value.length > MESSAGE_LIMITS.body) && <span className="msg-composer-hint" aria-live="off">{composerHint({ touch, length: value.length })}</span>}
    </div>
  </div>;
}

const maxHeight = () => typeof window === "undefined" ? 240 : Math.max(96, Math.min(240, Math.round(window.innerHeight * 0.3)));
