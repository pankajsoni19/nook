import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { SendHorizontal, SmilePlus } from "lucide-react";
import { MESSAGE_LIMITS } from "../../shared/messages";
import { LazyEmojiPickerPanel } from "../ui/emojiPickerLazy";
import { useSheet } from "../ui/Listbox";
import { composerHint, composerKeyAction, isTouchDevice, readDraft, sendableText, writeDraft, type ComposerAction, type DraftScope } from "./composerModel";
import { grow } from "./MessageRow";
import { beginSend } from "./perf";
import { useComposerPicker } from "./useComposerEmoji";
import { useComposerSuggest } from "./useComposerMentions";
import { displayMentions } from "./messageMentionsModel";

/**
 * The composer (docs/plan/MESSAGES.md §5.6 "Composer", D1514): an auto-growing textarea in a bordered
 * box, the emoji picker, a yellow Send, and a hint line of fixed height. The keys are composerModel's;
 * the draft is kept per channel and per thread on this device, saved as you type. Emoji (the `:shortcode`
 * list, `:name:` conversion, the picker) are lane EMOJI's shared pieces (useComposerEmoji.tsx); while the
 * list is open it takes Enter, Tab, the arrows and Escape, so Enter picks and never sends.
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
  /** You may use `@channel` here (a typed `@channel` converts on send, D1545). */
  canMentionChannel?: boolean;
  /** Who wrote last in the conversation (the @ list's order). */
  activity?: () => ReadonlyMap<string, number>;
};

const DRAFT_SAVE_MS = 250;

export function Composer({ scope, label, placeholder, onSend, onEditLast, onEscape, onNavigate, broadcastTo, autoFocus = false, canMentionChannel = false, activity }: ComposerProps) {
  // A draft is kept in the stored syntax; the box shows its mentions as @Name (D1545).
  const [opened] = useState(() => displayMentions(readDraft(scope), null));
  const initial = opened.text;
  const [value, setValue] = useState(initial);
  const [broadcast, setBroadcast] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const emojiRef = useRef<HTMLButtonElement>(null);
  const pickerRoot = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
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
    const draft = displayMentions(readDraft(scope), null);
    if (textRef.current) textRef.current.value = draft.text;
    emoji.setTokens(draft.tokens);
    setValue(draft.text);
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
    writeDraft(scope, storedRef.current(valueRef.current));
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (next: string) => {
    setValue(next);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; writeDraft(scope, storedRef.current(next)); }, DRAFT_SAVE_MS);
  };

  const send = () => {
    const typed = sendableText(value);
    const text = typed === null ? null : sendableText(emoji.stored(typed));
    if (text === null) return;
    beginSend();
    onSend(text, { broadcast: Boolean(broadcastTo) && broadcast });
    // "Also send to #channel" is for one reply: it unticks after each send (Slack).
    setBroadcast(false);
    if (textRef.current) textRef.current.value = "";
    setValue("");
    valueRef.current = "";
    emoji.setTokens([]);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    writeDraft(scope, "");
    textRef.current?.focus({ preventScroll: true });
  };

  const emoji = useComposerSuggest({ ref: textRef, value, onText: change, channelId: scope.channelId, userId: scope.userId, canMentionChannel, initialTokens: opened.tokens, activity });
  const storedRef = useRef(emoji.stored);
  storedRef.current = emoji.stored;
  const picker = useComposerPicker({ textRef, boxRef, buttonRef: emojiRef, rootRef: pickerRoot, value, write: emoji.write });

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // The `@` and `:shortcode` lists first: Enter or Tab picks, Escape closes only the list (not the thread).
    if (emoji.keyDown(event)) return;
    // Any Enter while a list is open (Ctrl/⌘+Enter too) never sends: the list is what the key is about.
    if (emoji.open && event.key === "Enter") { event.preventDefault(); return; }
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

  const sendable = sendableText(value) !== null;
  return <div className="msg-composer">
    <div ref={boxRef} className="msg-composer-box">
      {/*
        Uncontrolled on purpose: React keeps a controlled textarea's defaultValue (its child text) in step
        with every keystroke, and a text node changing under the shell's :has() rules restyled the whole
        page on each key (40-70 ms with 450 rows mounted; QA trace). The state mirrors the box for Send and the hint.
      */}
      <textarea ref={textRef} className="msg-composer-input" defaultValue={initial} rows={1} aria-label={label} placeholder={placeholder}
        enterKeyHint={touch ? "enter" : "send"} {...emoji.props} onKeyDown={onKeyDown} />
      {emoji.list}
      <div ref={pickerRoot} className="msg-composer-tools">
        <button ref={emojiRef} type="button" className="msg-composer-tool" aria-label="Insert emoji" title="Insert emoji" aria-haspopup="dialog" aria-expanded={picker.open}
          onMouseDown={(event) => event.preventDefault()} onClick={picker.toggle}><SmilePlus /></button>
        {picker.open && <LazyEmojiPickerPanel insert sheet={sheet} anchorRef={picker.anchorRef} containerRef={pickerRoot} title="Insert emoji"
          onPick={picker.insert} onClose={picker.close} returnFocus={picker.restore} />}
        <button type="button" className="msg-send" onClick={send} disabled={!sendable} aria-label="Send message"><SendHorizontal aria-hidden="true" /><span>Send</span></button>
      </div>
    </div>
    <div className="msg-composer-foot">
      {broadcastTo && <label className="msg-broadcast"><input type="checkbox" checked={broadcast} onChange={(event) => setBroadcast(event.target.checked)} />Also send to {broadcastTo}</label>}
      {/* The thread pane is narrow: next to "Also send to #channel" the hint shows only when it matters (over the limit). */}
      {(!broadcastTo || value.length > MESSAGE_LIMITS.body) && <span className="msg-composer-hint" aria-live="off">{composerHint({ touch, length: value.length })}</span>}
    </div>
  </div>;
}

const maxHeight = () => typeof window === "undefined" ? 240 : Math.max(96, Math.min(240, Math.round(window.innerHeight * 0.3)));
