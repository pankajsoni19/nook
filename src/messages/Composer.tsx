import { lazy, Suspense, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject } from "react";
import { CaseSensitive, Megaphone, SendHorizontal, SmilePlus } from "lucide-react";
import { MESSAGE_LIMITS, type MessageFile } from "../../shared/messages";
import { LazyEmojiPickerPanel } from "../ui/emojiPickerLazy";
import { useSheet } from "../ui/Listbox";
import { usePasteFiles } from "../ui/attachments/usePasteFiles";
import { asksChannelMention, channelNoteFor, composerHint, composerKeyAction, isTouchDevice, readDraft, sendableText, writeDraft, type ComposerAction, type DraftScope } from "./composerModel";
import { grow } from "./MessageRow";
import { beginSend } from "./perf";
import { useComposerPicker } from "./useComposerEmoji";
import { useTypeToSearch } from "./pickerSearch";
import { useComposerSuggest } from "./useComposerMentions";
import { displayMentions, type ChannelMentionRule } from "../ui/mentions/mentionTokensModel";
import { pendingFileView, sendGate } from "./attachModel";
import { AttachButton, chipHelpers, useAttachQueue } from "./ComposerFiles";
import { formatShortcut, isMac, readFormatBar, writeFormatBar } from "./formatKeys";
import { lazyPart, warmLater, warmOn } from "./lazyPart";

/** MSG-E: the first-use note about asking an agent (AgentParts, loaded on first use). */
const AgentFirstUse = lazyPart("agentparts", () => import("./AgentParts").then((module) => module.AgentFirstUse));
/** MSG-F (the chunk budget, D1594): the file chips load outside the Messages chunk, fetched once a composer is on screen. */
const loadComposerParts = () => import("./ComposerParts");
const FileChips = lazyPart("composerparts", () => loadComposerParts().then((module) => module.FileChips));
warmLater(FileChips.preload);

/**
 * The formatting row and what its buttons and shortcuts write load with the row or the first shortcut
 * (review C: kept out of the Messages chunk). Loaded once the composer has focus, so a shortcut rarely waits.
 */
const loadFormatBar = () => import("./FormatBar");
const FormatBar = lazy(() => loadFormatBar().then((module) => ({ default: module.FormatBar })));

/**
 * The composer (docs/plan/MESSAGES.md §5.6 "Composer", D1514): an auto-growing textarea in a bordered
 * box, the emoji picker, a yellow Send, and a hint line of fixed height. The keys are composerModel's;
 * the draft is kept per channel and per thread on this device, saved as you type. Emoji (the `:shortcode`
 * list, `:name:` conversion, the picker) are lane EMOJI's shared pieces (useComposerEmoji.tsx); while the
 * list is open it takes Enter, Tab, the arrows and Escape, so Enter picks and never sends.
 *
 * MSG-C: files (§8.2: the attach menu, paste, a drop on the pane through `attachRef`, chips with
 * progress; Send waits for uploads and says why), and the formatting row ("Aa", §8.6, D1561) with
 * Slack's shortcuts while no suggestion list is open. The row's open state is kept per person.
 */

export type SendOptions = { broadcast: boolean; files: MessageFile[]; confirmFiles: boolean };

type ComposerProps = {
  scope: DraftScope;
  label: string;
  placeholder: string;
  onSend: (text: string, options: SendOptions) => void;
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
  /** You may attach files (D1553 `you.canAttach`); without it there is no attach button, and a pasted or dropped file says why. */
  canAttach?: boolean;
  /** The pane's drop zone hands dropped files to this composer. */
  attachRef?: MutableRefObject<((files: File[]) => void) | null>;
  /** Your team role (a refused attach names it: "Guests can't attach files."). */
  role?: string;
  /** Review C B3: whether `@channel` may be used here, or why not (the @ list's row and the note under the box). */
  channelRule?: ChannelMentionRule;
  /** How many files wait in the box (the pane says they were dropped when posting ends, review C). */
  pendingFilesRef?: MutableRefObject<number>;
  /** MSG-E (D1584): the @ list offers agents here (`you.canMentionAgents`). */
  canMentionAgents?: boolean;
  /** MSG-E fixes (C): the @ list's hint when no one matches (a DM: where agents can be asked). */
  agentsHint?: string | null;
  /**
   * MSG-F (D1597): asks before an `@channel` that notifies a large conversation ("Notify all 35 people in
   * #big-room?"); true sends. Cancel (or Escape, or Back) keeps the text, files and cursor; focus returns to `opener`.
   */
  askChannel?: (reach: number, opener: HTMLElement | null) => Promise<boolean>;
};

const DRAFT_SAVE_MS = 250;

export function Composer({ scope, label, placeholder, onSend, onEditLast, onEscape, onNavigate, broadcastTo, autoFocus = false, canMentionChannel = false, activity, canAttach = false, attachRef, role, channelRule, pendingFilesRef, canMentionAgents = false, agentsHint = null, askChannel }: ComposerProps) {
  // A draft is kept in the stored syntax; the box shows its mentions as @Name (D1545).
  const [opened] = useState(() => displayMentions(readDraft(scope), null));
  const initial = opened.text;
  const [value, setValue] = useState(initial);
  const [broadcast, setBroadcast] = useState(false);
  const [formatOpen, setFormatOpen] = useState(() => readFormatBar(scope.userId));
  const [linkRequest, setLinkRequest] = useState(0);
  const [linkAsking, setLinkAsking] = useState(false);
  /** MSG-E: an agent was picked here: the first-use note shows (until "Got it", per person and device). */
  const [agentNote, setAgentNote] = useState(false);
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
  const files = useAttachQueue({ canAttach, role });
  if (pendingFilesRef) pendingFilesRef.current = files.queue.length;

  // Another channel or thread: its own draft (pending files are not carried over).
  const loadedScope = useRef(scopeKey);
  useEffect(() => {
    if (loadedScope.current === scopeKey) return;
    loadedScope.current = scopeKey;
    const draft = displayMentions(readDraft(scope), null);
    if (textRef.current) textRef.current.value = draft.text;
    emoji.setTokens(draft.tokens);
    setValue(draft.text);
    setBroadcast(false);
    files.reset();
  }, [scopeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // A file pasted into the box (an image from the clipboard) joins the files; a text paste is the browser's.
  usePasteFiles(textRef, files.addFiles);
  useEffect(() => {
    if (!attachRef) return undefined;
    attachRef.current = files.addFiles;
    return () => { if (attachRef.current === files.addFiles) attachRef.current = null; };
  }, [attachRef, files.addFiles]);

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

  const typed = sendableText(value);
  const gate = sendGate(files.queue, typed !== null, files.handing);

  // MSG-F (D1597): one question at a time; the answer sends what the box holds then (the latest render's send).
  const asking = useRef(false);
  const sendNowRef = useRef<() => void>(() => undefined);
  const send = () => {
    if (!gate.canSend || asking.current) return;
    if (askChannel && channelRule && typed !== null && asksChannelMention(value, channelRule, scope.channelId)) {
      asking.current = true;
      void askChannel(channelRule.reach, textRef.current).then((yes) => { asking.current = false; if (yes) sendNowRef.current(); });
      return;
    }
    sendNow();
  };
  const sendNow = () => {
    if (!gate.canSend) return;
    const text = typed === null ? "" : sendableText(emoji.stored(typed)) ?? "";
    if (!text && !files.queue.length) return;
    beginSend();
    onSend(text, { broadcast: Boolean(broadcastTo) && broadcast, files: files.queue.map(pendingFileView), confirmFiles: files.queue.some((item) => item.confirmed) });
    // "Also send to #channel" is for one reply: it unticks after each send (Slack).
    setBroadcast(false);
    files.clear();
    if (textRef.current) textRef.current.value = "";
    setValue("");
    valueRef.current = "";
    emoji.setTokens([]);
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    writeDraft(scope, "");
    textRef.current?.focus({ preventScroll: true });
  };
  sendNowRef.current = sendNow;

  const emoji = useComposerSuggest({ ref: textRef, value, onText: change, channelId: scope.channelId, userId: scope.userId, canMentionChannel, initialTokens: opened.tokens, activity, channelRule,
    agents: canMentionAgents, emptyHint: agentsHint, onAgentPicked: () => setAgentNote(true) });
  // `@channel` in the box: why it will not notify anyone, or how many it will tell (a note, never a dialog).
  const atNote = channelRule ? channelNoteFor(value, channelRule, scope.channelId) : null;
  const storedRef = useRef(emoji.stored);
  storedRef.current = emoji.stored;
  const picker = useComposerPicker({ textRef, boxRef, buttonRef: emojiRef, rootRef: pickerRoot, value, write: emoji.write });
  // MSG-G: on a phone sheet (focus starts on an emoji), a typed character goes to the picker's search;
  // on a wide screen, keys typed before the popover is up are held for its search (not the composer).
  useTypeToSearch(picker.open, !sheet);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // The `@` and `:shortcode` lists first: Enter or Tab picks, Escape closes only the list (not the thread).
    if (emoji.keyDown(event)) return;
    // Any Enter while a list is open (Ctrl/⌘+Enter too) never sends: the list is what the key is about.
    if (emoji.open && event.key === "Enter") { event.preventDefault(); return; }
    // Formatting shortcuts (D1561), only with no list open. ⌘K/Ctrl+K is a link only over a selection: otherwise it stays the app's search.
    if (!emoji.open && !event.nativeEvent.isComposing) {
      const format = formatShortcut({ key: event.key, code: event.nativeEvent.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey }, isMac());
      const element = textRef.current;
      // Ctrl/⌘+Shift+U (Slack's) asks for a link with or without a selection.
      const linkKey = format === "link" && event.shiftKey;
      if (format && element && (format !== "link" || linkKey || element.selectionStart !== element.selectionEnd)) {
        event.preventDefault();
        if (format === "link") { setLinkAsking(true); setLinkRequest((count) => count + 1); }
        else void loadFormatBar().then((module) => module.formatTextarea(element, format, emoji.write));
        return;
      }
    }
    const action = composerKeyAction({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, { touch, empty: value.length === 0 && !files.queue.length });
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

  const toggleFormat = () => {
    const next = !formatOpen;
    setFormatOpen(next);
    writeFormatBar(scope.userId, next);
    textRef.current?.focus({ preventScroll: true });
  };

  const sendable = gate.canSend && (typed !== null || files.queue.length > 0);
  // A failed upload's reason is said once, under the chips (review C): the hint stays the usual one.
  const failedFile = files.queue.some((item) => item.status === "failed");
  const hint = (failedFile ? null : gate.reason) ?? composerHint({ touch, length: value.length });
  return <div className="msg-composer">
    {/* MSG-J (D1620): where a notice about the box goes (the `@` list's code failed): directly above it, in the flow. */}
    <div className="msg-composer-above" />
    {/* MSG-E fixes (C): only while an agent picked here stands in the box (a removed token, an emptied box, a send: gone). */}
    {agentNote && canMentionAgents && emoji.holdsAgent && <Suspense fallback={null}><AgentFirstUse userId={scope.userId} onDone={() => setAgentNote(false)} /></Suspense>}
    <div ref={boxRef} className={`msg-composer-box${formatOpen ? " msg-format-open" : ""}`}>
      {(files.queue.length > 0 || files.notice) && <Suspense fallback={null}><FileChips files={files} helpers={chipHelpers} /></Suspense>}
      {/* While its code loads, the open row keeps its height (nothing moves when it arrives). */}
      {(formatOpen || linkAsking) && <Suspense fallback={formatOpen ? <div className="msg-format-wrap msg-format-loading" aria-hidden="true"><div className="msg-format-bar" /></div> : null}>
        <FormatBar textRef={textRef} write={emoji.write} showBar={formatOpen} linkRequest={linkRequest} onLinkDone={() => setLinkAsking(false)} />
      </Suspense>}
      {/*
        Uncontrolled on purpose: React keeps a controlled textarea's defaultValue (its child text) in step
        with every keystroke, and a text node changing under the shell's :has() rules restyled the whole
        page on each key (40-70 ms with 450 rows mounted; QA trace). The state mirrors the box for Send and the hint.
      */}
      <textarea ref={textRef} className="msg-composer-input" defaultValue={initial} rows={1} aria-label={label} placeholder={placeholder}
        enterKeyHint={touch ? "enter" : "send"} {...emoji.props} onKeyDown={onKeyDown} onFocus={() => { preloadFormat(); warmOn("composer"); }} />
      {emoji.list}
      <div ref={pickerRoot} className="msg-composer-tools">
        {canAttach && <AttachButton files={files} />}
        <button type="button" className="msg-composer-tool msg-format-toggle" aria-label="Formatting" title="Show formatting" aria-pressed={formatOpen}
          onMouseDown={(event) => event.preventDefault()} onClick={toggleFormat}><CaseSensitive /></button>
        <button ref={emojiRef} type="button" className="msg-composer-tool" aria-label="Insert emoji" title="Insert emoji" aria-haspopup="dialog" aria-expanded={picker.open}
          onMouseDown={(event) => event.preventDefault()} onClick={picker.toggle}><SmilePlus /></button>
        {picker.open && <LazyEmojiPickerPanel insert sheet={sheet} anchorRef={picker.anchorRef} containerRef={pickerRoot} title="Insert emoji"
          onPick={picker.insert} onClose={picker.close} returnFocus={picker.restore} />}
        <button type="button" className="msg-send" onClick={send} disabled={!sendable} aria-label={gate.reason ? `Send message (${gate.reason})` : "Send message"} title={gate.reason ?? undefined}>
          <SendHorizontal aria-hidden="true" /><span>Send</span>
        </button>
      </div>
    </div>
    {atNote && <p className="msg-composer-note" role="status"><Megaphone aria-hidden="true" /><span>{atNote}</span></p>}
    <div className="msg-composer-foot">
      {broadcastTo && <label className="msg-broadcast"><input type="checkbox" checked={broadcast} onChange={(event) => setBroadcast(event.target.checked)} />Also send to {broadcastTo}</label>}
      {/* The thread pane is narrow: next to "Also send to #channel" the hint shows only when it matters (over the limit, uploading). */}
      {(!broadcastTo || value.length > MESSAGE_LIMITS.body || (gate.reason && !failedFile)) && <span className={`msg-composer-hint${gate.reason && !failedFile ? " msg-composer-wait" : ""}`} aria-live="off">{hint}</span>}
    </div>
  </div>;
}

/** The formatting code, fetched after the composer gets focus (idle), so the first shortcut finds it. */
let formatPreloaded = false;
const preloadFormat = () => {
  if (formatPreloaded) return;
  formatPreloaded = true;
  const later = typeof window !== "undefined" && "requestIdleCallback" in window ? (run: () => void) => window.requestIdleCallback(run, { timeout: 2000 }) : (run: () => void) => window.setTimeout(run, 300);
  later(() => { void loadFormatBar(); });
};

const maxHeight = () => typeof window === "undefined" ? 240 : Math.max(96, Math.min(240, Math.round(window.innerHeight * 0.3)));
