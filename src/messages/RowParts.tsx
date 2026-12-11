import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { CircleAlert, UserPlus } from "lucide-react";
import type { MessageView } from "../../shared/messages";
import { useSheet } from "../ui/Listbox";
import { EMOJI_LOAD_FAILED, emojiCatalogIfLoaded, loadEmojiCatalog } from "../ui/emojiData";
import { EmojiPickerPanel } from "../ui/EmojiPicker";
import { failureText } from "./api";
import { asksChannelMention, editKeyAction, isTouchDevice, sendableText } from "./composerModel";
import { FormatBar, formatTextarea } from "./FormatBar";
import { useTypeToSearch } from "./pickerSearch";
import { formatShortcut, isMac } from "./formatKeys";
import { useComposerSuggest } from "./useComposerMentions";
import { authorActivity, displayMentions, notInChannelText, rebaseTokens } from "../ui/mentions/mentionTokensModel";
import { MessageFiles } from "./MessageFiles";
import { emojiLoading, grow, holdKeys, keepEditDraft, reactionKeyWhenReady, RowActionsContext, takeEditDraft, takeHeldKeys, takeStandIn } from "./MessageRow";
import { draftOnClose } from "./editDraftModel";
import type { PostNotice } from "./storeModel";

/**
 * MSG-F (the chunk budget, D1594): parts of a message row needed only after a click or a send, loaded
 * outside the Messages chunk and fetched as soon as Messages is up: the inline edit box, the full
 * reaction picker's glue, and the note under your own message after a post. While the edit box loads
 * the row keeps showing the message as it was (nothing moves until the box is there, the same change a
 * synchronous edit makes).
 */
export function EditBox({ message }: { message: MessageView }) {
  const actions = useContext(RowActionsContext)!;
  const own = message.author?.id === actions.me;
  const [kept] = useState(() => takeEditDraft(message.id));
  // The box shows mentions as @Name (D1545): the stored syntax goes back in on save.
  const [opened] = useState(() => displayMentions(kept?.markdown ?? message.markdown, message.mentions));
  // H1 (D1604): what was typed into the stand-in while this code loaded, with its selection and focus.
  const [held] = useState(() => takeStandIn(message.id));
  const [value, setValue] = useState(held?.value ?? opened.text);
  const ref = useRef<HTMLTextAreaElement>(null);
  const initial = useRef(opened.text);
  const unchanged = useRef(kept ? null : opened.text);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    // No scroll from focus: the timeline brings the whole edit box into view itself (B1). In the same
    // commit as the mount (a layout effect), so a key typed right after never finds the focus gone.
    if (!held || held.focused) element.focus({ preventScroll: true });
    element.setSelectionRange(held?.start ?? element.value.length, held?.end ?? element.value.length);
    grow(element);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // MSG-C: your own files on the message can be removed here (removeFileIds); the text may then be empty while files or a forward remain.
  const [removing, setRemoving] = useState<ReadonlySet<string>>(() => new Set(kept?.removeFileIds ?? []));
  const files = message.files ?? [];
  const keepsSomething = files.some((file) => !removing.has(file.id)) || Boolean(message.forward);
  // MSG-G (D1607): closed any way but Save or Cancel (Back at phone width, the pane pruned), the words stay
  // as this message's edit draft for the session (editDraftModel).
  const finished = useRef(false);
  const cancel = () => { finished.current = true; actions.onCancelEdit(); };
  const leaving = useRef<() => void>(() => undefined);
  leaving.current = () => {
    const draft = draftOnClose({ finished: finished.current, original: displayMentions(message.markdown, message.mentions).text, current: ref.current?.value ?? value,
      stored: () => emoji.stored(ref.current?.value ?? value), removeFileIds: [...removing] });
    if (draft) keepEditDraft(message.id, draft.markdown, null, draft.removeFileIds);
  };
  useLayoutEffect(() => () => leaving.current(), []);
  const save = () => {
    const typed = sendableText(value);
    const text = typed === null ? (keepsSomething ? "" : null) : sendableText(emoji.stored(typed));
    if (text === null) return;
    if ((value === unchanged.current || text === message.markdown) && !removing.size) { cancel(); return; }
    // MSG-F (D1597): an edit that adds `@channel` here asks first; Cancel goes back to the box as it was.
    const rule = actions.channelRule;
    if (actions.askChannel && rule && asksChannelMention(value, rule, message.channelId, initial.current)) {
      if (asking.current) return;
      asking.current = true;
      const removed = [...removing];
      void actions.askChannel(rule.reach, ref.current).then((yes) => { asking.current = false; if (yes) { finished.current = true; actions.onSaveEdit(message, text, removed); } });
      return;
    }
    finished.current = true;
    actions.onSaveEdit(message, text, [...removing]);
  };
  const asking = useRef(false);
  const emoji = useComposerSuggest({ ref, value, onText: (text) => { setValue(text); if (ref.current) grow(ref.current); }, channelId: message.channelId, userId: actions.me,
    canMentionChannel: actions.canMentionChannel, initialTokens: held ? rebaseTokens(opened.tokens, opened.text, held.value, held.end) : opened.tokens, activity: () => authorActivity(actions.store.state.caches[message.channelId]?.messages ?? []) });
  // MSG-F: the formatting row and its shortcuts, as in the composer (Ctrl/⌘+Shift+U asks for a link with or
  // without a selection; Ctrl/⌘+K only over one). The row arrives with this part (one lazy load).
  const [linkRequest, setLinkRequest] = useState(0);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // The `@` and `:shortcode` lists first: Enter or Tab picks (never saves), Escape closes the list (not the edit).
    if (emoji.keyDown(event)) return;
    if (emoji.open && event.key === "Enter") { event.preventDefault(); return; }
    if (!emoji.open && !event.nativeEvent.isComposing) {
      const format = formatShortcut({ key: event.key, code: event.nativeEvent.code, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey, altKey: event.altKey }, isMac());
      const element = ref.current;
      if (format && element && (format !== "link" || event.shiftKey || element.selectionStart !== element.selectionEnd)) {
        event.preventDefault();
        if (format === "link") setLinkRequest((count) => count + 1);
        else formatTextarea(element, format, emoji.write);
        return;
      }
    }
    const action = editKeyAction({ key: event.key, shiftKey: event.shiftKey, altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, isComposing: event.nativeEvent.isComposing, keyCode: event.keyCode }, { touch: isTouchDevice() });
    if (action === "cancel") { event.preventDefault(); event.stopPropagation(); cancel(); }
    if (action === "save") { event.preventDefault(); save(); }
  };
  return <form className="msg-edit" noValidate onSubmit={(event) => { event.preventDefault(); save(); }}>
    {/* Uncontrolled (see Composer): a stable defaultValue, so typing never rewrites the textarea's child text. */}
    <textarea ref={ref} className="msg-edit-input" defaultValue={held?.value ?? initial.current} rows={1} aria-label="Edit message" {...emoji.props} onKeyDown={onKeyDown} />
    {emoji.list}
    <FormatBar textRef={ref} write={emoji.write} linkRequest={linkRequest} />
    {own && files.length > 0 && <MessageFiles files={files} removing={removing} onRemove={(file) => setRemoving((current) => {
      const next = new Set(current);
      if (next.has(file.id)) next.delete(file.id); else next.add(file.id);
      return next;
    })} />}
    {kept?.error && <p className="msg-edit-error" role="alert"><CircleAlert aria-hidden="true" /><span>Not saved: {kept.error}</span></p>}
    <div className="msg-edit-actions">
      <span className="msg-edit-hint">Escape to cancel · Enter to save</span>
      <button type="button" className="msg-button" onClick={cancel}>Cancel</button>
      <button type="submit" className="msg-button msg-button-primary" disabled={sendableText(value) === null && !(keepsSomething && (removing.size > 0 || value !== unchanged.current))}>Save</button>
    </div>
  </form>;
}

/** The shared emoji picker as a reaction picker (search, groups, recents; a skin-toned pick reacts with the base emoji, D1542). */
export function FullReactionPicker({ anchorRef, containerRef, onPick, onFail, onClose, onWaiting, sheet: forceSheet, history }: { anchorRef: RefObject<HTMLElement | null>; containerRef: RefObject<HTMLElement | null>; onPick: (key: string) => void; onFail?: (text: string) => void; onClose: () => void; onWaiting?: (waiting: boolean) => void; sheet?: boolean; history?: { layerKey?: string; reopen?: () => void } }) {
  const autoSheet = useSheet("auto");
  const sheet = forceSheet ?? autoSheet;
  // MSG-B leftover (D1562): while the emoji set loads, the picker's place says so (it used to stay blank).
  const [ready, setReady] = useState(() => emojiCatalogIfLoaded() !== null);
  useEffect(() => {
    if (ready) return undefined;
    let live = true;
    loadEmojiCatalog().then(() => { if (live) setReady(true); }, () => { if (live) { onFail?.(EMOJI_LOAD_FAILED); onClose(); } });
    return () => { live = false; };
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (ready) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, onClose]);
  // M2 (D1604): keys typed while the picker loaded go into its search field (rendered with this, not lazily).
  useLayoutEffect(() => {
    if (!ready) return holdKeys();
    const text = takeHeldKeys();
    const search = document.querySelector<HTMLInputElement>(".emoji-picker-head input");
    if (text && search) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, search.value + text);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return undefined;
  }, [ready]);
  // MSG-G: on a phone sheet (focus starts on an emoji), a key typed after it is up goes to its search too.
  useTypeToSearch(sheet && ready);
  if (!ready) return emojiLoading(sheet);
  return <EmojiPickerPanel insert sheet={sheet} anchorRef={anchorRef} containerRef={containerRef} title="Add reaction" history={history}
    onPick={(glyph) => { onClose(); reactionKeyWhenReady(glyph, onPick, onFail, onWaiting); }} onClose={onClose} returnFocus={() => anchorRef.current?.focus({ preventScroll: true })} />;
}

/** Under your own message after a post or an edit (D1538): who was not notified because they are not in it, and refused `@channel`s. */
export function PostNoticeBar({ message, notice, agentLine }: { message: MessageView; notice: PostNotice; agentLine: ReactNode }) {
  const actions = useContext(RowActionsContext)!;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = notice.notInChannel.map((person) => person.name);
  return <div className="msg-post-notice" role="status">
    <CircleAlert aria-hidden="true" />
    <div className="msg-post-notice-text">
      {names.length > 0 && <p>{notInChannelText(names, actions.where)} {actions.canAddPeople ? "They were not notified." : "They were not notified, and only people in it can read it."}</p>}
      {notice.warnings.map((warning) => <p key={warning.code}>{warning.message}</p>)}
      {agentLine}
      {error && <p className="msg-inline-error" role="alert">{error}</p>}
    </div>
    <div className="msg-post-notice-actions">
      {names.length > 0 && actions.canAddPeople && <button type="button" className="msg-button msg-button-primary" disabled={busy} onClick={() => {
        setBusy(true);
        setError(null);
        actions.onAddFromNotice(message, notice.notInChannel).catch((reason: unknown) => setError(failureText(reason, "Could not add them"))).finally(() => setBusy(false));
      }}><UserPlus aria-hidden="true" />{busy ? "Adding…" : `Add to ${actions.where}`}</button>}
      <button type="button" className="msg-button" onClick={() => actions.store.dismissNotice(message.id)}>Dismiss</button>
    </div>
  </div>;
}
