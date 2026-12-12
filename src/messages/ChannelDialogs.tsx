import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CircleAlert, CornerUpRight, Globe, Lock, Search, TriangleAlert, X } from "lucide-react";
import type { ChannelSummary, ChannelView, ConvertResult, MessageView } from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { errorCode, failureText } from "./api";
import { DmAvatar } from "./ChannelList";
import { conversationTitle } from "./dmModel";
import { addTarget, FORWARD_MAX, FORWARD_TOO_LARGE_TEXT, filesToConfirm, forwardHint, forwardTargets, refusalText, removeTarget, shareFilesText, type ForwardTarget, type ShareFile } from "./forwardModel";
import { plainMentions } from "../ui/mentions/mentionTokensModel";
import { mayHoldStoredChannelMention } from "../../shared/messages";
import { channelNameHint, tidyChannelName } from "./routeModel";
import { LAYER } from "./layers";

/**
 * MSG-C dialogs, loaded when first opened (the Messages chunk stays within its budget): Forward
 * (docs/plan/MESSAGES.md §8.3, D1554) and the conversions (§8.4, D1559). Each is a history layer:
 * Back closes it, Forward opens it again.
 */

// ---------------------------------------------------------------- forward

export function ForwardDialog({ message, channels, me, onClose, onForward, askChannel }: {
  message: MessageView;
  channels: readonly ChannelSummary[];
  me: string;
  onClose: () => void;
  /**
   * Sends; rejects with the server's refusal (FORWARD_REFUSED names each target; CONFIRM_REQUIRED names
   * your Files items that would open to new people, sent again with `confirmFiles` once you agree).
   */
  onForward: (targets: ForwardTarget[], comment: string, confirmFiles: boolean) => Promise<void>;
  /**
   * MSG-J (D1620): asks before a note whose stored `@channel` reaches a large target conversation (the
   * message box's question); false keeps the dialog and the note as they are.
   */
  askChannel?: (targets: readonly ForwardTarget[], comment: string, opener: HTMLElement | null) => boolean | Promise<boolean>;
}) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.forward}:${message.id}` });
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ForwardTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<Record<string, string>>({});
  /** 409 CONFIRM_REQUIRED: the files the person is asked about, for the conversations chosen now. */
  const [confirming, setConfirming] = useState<ShareFile[] | null>(null);
  const [active, setActive] = useState(0);
  const comment = useRef<HTMLTextAreaElement>(null);
  const asking = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const byId = useMemo(() => new Map(channels.map((channel) => [channel.id, channel])), [channels]);
  const results = useMemo(() => forwardTargets(channels, (channel) => conversationTitle(channel, me), query).filter((item) => !chosen.some((pick) => pick.id === item.id)), [channels, me, query, chosen]);
  const full = chosen.length >= FORWARD_MAX;
  useEffect(() => { setActive(0); }, [query]);

  const pick = (target: ForwardTarget) => {
    if (full) return;
    setChosen((current) => addTarget(current, target));
    setQuery("");
    setRefused({});
    setConfirming(null);
    searchRef.current?.focus();
  };
  const submit = async (confirmFiles = false, opener: HTMLElement | null = null) => {
    if (!chosen.length || busy || asking.current) return;
    const note = comment.current?.value ?? "";
    // Asked once, before the first try (a files confirm after it is the same send).
    if (!confirmFiles && askChannel && mayHoldStoredChannelMention(note)) {
      asking.current = true;
      // MSG-J review (D1621): a check that fails is never a yes: the dialog stays, with its error line.
      let go = false;
      try { go = await askChannel(chosen, note, opener); } catch (reason) { setError(failureText(reason, "Could not forward the message")); return; } finally { asking.current = false; }
      if (!go) return;
    }
    setBusy(true);
    setError(null);
    setRefused({});
    try {
      await onForward(chosen, note, confirmFiles);
    } catch (reason) {
      const code = errorCode(reason);
      const payload = (reason as { payload?: { targets?: Array<{ target: string; code: string }> } }).payload;
      // CONFIRM_REQUIRED asks inline (below, with "Share and forward"); any other answer ends the question.
      const files = filesToConfirm(code, payload);
      setConfirming(files);
      if (files) setError(null);
      else if (code === "FORWARD_REFUSED" && payload?.targets) {
        setRefused(Object.fromEntries(payload.targets.map((item) => [item.target, refusalText(item.code)])));
        setError("Nothing was sent. Remove the conversations marked below, then forward again.");
      } else if (code === "FORWARD_TOO_LARGE") setError(FORWARD_TOO_LARGE_TEXT);
      else setError(failureText(reason, "Could not forward the message"));
      setBusy(false);
    }
  };
  const preview = (message.text || plainMentions(message.markdown, message.mentions)).replace(/\s+/gu, " ").trim() || (message.files?.length ? `${message.files.length} ${message.files.length === 1 ? "file" : "files"}` : "Message");
  return <ModalDialog title="Forward message" eyebrow="Messages" onClose={onClose} busy={busy} className="msg-dialog msg-forward-dialog">
    <form className="file-dialog-form msg-form" noValidate onSubmit={(event) => { event.preventDefault(); void submit(false, (event.nativeEvent as SubmitEvent).submitter ?? null); }}>
      <label htmlFor={`${listId}-search`}>To</label>
      <div className="msg-forward-to">
        {chosen.length > 0 && <ul className="msg-target-chips" aria-label="Forward to">
          {chosen.map((target) => {
            const why = refused[target.id];
            return <li key={target.id} className={`msg-target-chip${why ? " refused" : ""}`}>
              <TargetIcon target={target} channel={byId.get(target.id)} me={me} />
              <span className="msg-target-label">{target.label}</span>
              {why && <span className="msg-target-why">{why}</span>}
              <button type="button" className="msg-chip-button" aria-label={`Remove ${target.label}${why ? ` (${why})` : ""}`} onClick={() => { setChosen((current) => removeTarget(current, target.id)); setConfirming(null); setRefused((current) => { const next = { ...current }; delete next[target.id]; return next; }); }}><X /></button>
            </li>;
          })}
        </ul>}
        <div className="msg-sheet-search msg-forward-search">
          <Search aria-hidden="true" />
          <input ref={searchRef} id={`${listId}-search`} type="search" value={query} autoFocus autoComplete="off" spellCheck={false} disabled={full}
            placeholder={full ? "That's five" : "Search channels and people"} role="combobox" aria-expanded={!full && results.length > 0} aria-controls={listId}
            aria-activedescendant={results.length && !full ? `${listId}-${Math.min(active, results.length - 1)}` : undefined}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && results.length) { event.preventDefault(); setActive((value) => (value + 1) % results.length); }
              else if (event.key === "ArrowUp" && results.length) { event.preventDefault(); setActive((value) => (value - 1 + results.length) % results.length); }
              // Enter picks the highlighted conversation; it never sends the forward from the search box.
              else if (event.key === "Enter") { event.preventDefault(); if (query.trim() && results.length) pick(results[Math.min(active, results.length - 1)]!); }
              else if (event.key === "Backspace" && !query && chosen.length) { setChosen((current) => current.slice(0, -1)); setConfirming(null); }
            }} />
        </div>
      </div>
      <p className="file-dialog-hint msg-forward-hint" role="status">{forwardHint(chosen.length)}</p>
      {!full && <ul id={listId} className="msg-target-list" role="listbox" aria-label="Conversations">
        {results.slice(0, 50).map((target, index) => <li key={target.id} id={`${listId}-${index}`} role="option" aria-selected={index === active}>
          <button type="button" tabIndex={-1} className={index === active ? "active" : ""} onMouseEnter={() => setActive(index)} onClick={() => pick(target)}>
            <TargetIcon target={target} channel={byId.get(target.id)} me={me} /><span>{target.label}</span>
          </button>
        </li>)}
        {!results.length && <li className="msg-muted msg-target-empty">{query ? "No conversation matches." : "No other conversations."}</li>}
      </ul>}
      <label htmlFor={`${listId}-comment`}>Add a message <small>(optional)</small></label>
      {/* Uncontrolled (D1530), as Messages' other text boxes. */}
      <textarea ref={comment} id={`${listId}-comment`} className="msg-forward-comment" rows={2} maxLength={4000} placeholder="Say why you are forwarding it" />
      <div className="msg-forward-preview" aria-label="The message">
        <CornerUpRight aria-hidden="true" />
        <span><strong>{message.author?.name ?? "Unknown"}</strong> <span className="msg-forward-preview-text">{preview}</span></span>
      </div>
      {error && <p className="file-dialog-error" role="alert"><CircleAlert aria-hidden="true" /> {error}</p>}
      {confirming ? <>
        {/* 409 CONFIRM_REQUIRED (the D396 rule): your Files items open to new people only when you agree. */}
        <p className="msg-convert-warning msg-forward-confirm" role="alert"><TriangleAlert aria-hidden="true" /><span>{shareFilesText(confirming)}</span></p>
        <footer className="file-dialog-actions">
          <button type="button" className="secondary-button" onClick={() => setConfirming(null)} disabled={busy}>Cancel</button>
          <button type="button" className="primary-button" onClick={() => void submit(true)} disabled={busy || !chosen.length}>{busy ? "Forwarding…" : "Share and forward"}</button>
        </footer>
      </> : <footer className="file-dialog-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy || !chosen.length}>{busy ? "Forwarding…" : "Forward"}</button>
      </footer>}
    </form>
  </ModalDialog>;
}

function TargetIcon({ target, channel, me }: { target: ForwardTarget; channel?: ChannelSummary; me: string }) {
  if ((target.kind === "dm" || target.kind === "group_dm") && channel) return <DmAvatar people={channel.people} me={me} />;
  return target.private ? <Lock aria-hidden="true" className="msg-target-icon" /> : <span className="msg-target-hash" aria-hidden="true">#</span>;
}

// ---------------------------------------------------------------- conversions

export type ConvertKind = "group" | "private" | "public";

/**
 * A conversion (D1559): a group DM made a private channel (a name is required; it cannot be undone),
 * a public channel made private (only its members keep access), or a private one made public (the name
 * typed to confirm: everyone on the team will read its whole history, files included).
 */
export function ConvertDialog({ channel, kind, onClose, onConvert, onDone }: {
  channel: ChannelView;
  kind: ConvertKind;
  onClose: () => void;
  onConvert: (body: { to: "public" | "private"; name?: string; confirmName?: string }) => Promise<ConvertResult>;
  /** After a group DM became a channel: open it. */
  onDone?: (result: ConvertResult) => void;
}) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.convert}:${channel.id}.${kind}` });
  const [raw, setRaw] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [done, setDone] = useState<ConvertResult | null>(null);
  const id = useId();
  const name = tidyChannelName(raw);
  const hint = channelNameHint(raw, { touched, serverError: nameError });
  const typedOk = raw.trim().replace(/^#/, "") === channel.name;
  const submit = async () => {
    if (busy) return;
    if (kind === "group") { setTouched(true); if (channelNameHint(raw, { touched: true }).invalid) return; }
    if (kind === "public" && !typedOk) { setError("Type the channel's name exactly to confirm."); return; }
    setBusy(true);
    setError(null);
    try {
      const result = await onConvert(kind === "group" ? { to: "private", name } : kind === "public" ? { to: "public", confirmName: channel.name } : { to: "private" });
      if (kind === "group" && result.keyReachWidened) { setDone(result); setBusy(false); return; }
      onDone?.(result);
      onClose();
    } catch (reason) {
      if (errorCode(reason) === "NAME_TAKEN" || errorCode(reason) === "INVALID_NAME") { setNameError(failureText(reason, "That name is taken.")); document.getElementById(id)?.focus(); }
      else setError(failureText(reason, "Could not change the conversation"));
      setBusy(false);
    }
  };
  if (done) {
    return <ModalDialog title={`#${done.channel.name} is a private channel`} eyebrow="Converted" onClose={() => { onDone?.(done); onClose(); }} className="msg-dialog msg-convert">
      <div className="file-dialog-form msg-form">
        <p className="msg-convert-text">Its history and people are kept, and you are its owner. You can now add people and rename it from its details.</p>
        <p className="msg-convert-warning" role="note"><TriangleAlert aria-hidden="true" /><span>Keys allowed to read all channels will reach this conversation's history.</span></p>
        <footer className="file-dialog-actions">
          <button type="button" className="primary-button" autoFocus onClick={() => { onDone?.(done); onClose(); }}>Done</button>
        </footer>
      </div>
    </ModalDialog>;
  }
  const title = kind === "group" ? "Convert to a private channel" : kind === "private" ? `Make #${channel.name} private?` : `Make #${channel.name} public?`;
  return <ModalDialog title={title} eyebrow={kind === "group" ? "Group conversation" : "Channel settings"} onClose={onClose} busy={busy} className="msg-dialog msg-convert">
    <form className="file-dialog-form msg-form" noValidate onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {kind === "group" && <>
        <p className="msg-convert-text">The conversation becomes a private channel with the same people and history. You become its owner, and members can then add people.</p>
        <label htmlFor={id}>Channel name</label>
        <div className="msg-name-field">
          <span aria-hidden="true">#</span>
          <input id={id} value={raw} autoFocus autoComplete="off" spellCheck={false} placeholder="e.g. launch-crew" maxLength={100} aria-invalid={hint.invalid ? true : undefined} aria-describedby={`${id}-hint`}
            onChange={(event) => { setRaw(event.target.value); setNameError(null); setError(null); }} onBlur={() => setTouched(Boolean(raw))} />
        </div>
        <p id={`${id}-hint`} className={`msg-name-hint ${hint.invalid ? "file-dialog-error" : "file-dialog-hint"}`} role={nameError ? "alert" : undefined}>{hint.text}</p>
        <p className="msg-convert-warning" role="note"><TriangleAlert aria-hidden="true" /><span>This can't be undone: it stays a channel. Keys allowed to read all channels will reach this conversation's history.</span></p>
      </>}
      {kind === "private" && <>
        <p className="msg-convert-text"><Lock aria-hidden="true" className="msg-inline-icon" />Only the people in #{channel.name} will be able to find and read it, its history included. Others on the team lose access, and links to it stop working for them.</p>
        <p className="msg-convert-warning" role="note"><TriangleAlert aria-hidden="true" /><span>Owners can make it public again later. A line in the channel records the change.</span></p>
      </>}
      {kind === "public" && <>
        <p className="msg-convert-text"><Globe aria-hidden="true" className="msg-inline-icon" />Everyone on the team will be able to find, join and read the full history of #{channel.name}, including its files.</p>
        <label htmlFor={id}>Type <strong>{channel.name}</strong> to confirm</label>
        <div className="msg-name-field">
          <span aria-hidden="true">#</span>
          <input id={id} value={raw} autoFocus autoComplete="off" spellCheck={false} placeholder={channel.name} maxLength={100} aria-invalid={error && !typedOk ? true : undefined}
            onChange={(event) => { setRaw(event.target.value); setError(null); }} />
        </div>
      </>}
      {error && <p className="file-dialog-error" role="alert">{error}</p>}
      <footer className="file-dialog-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className={kind === "public" ? "danger-button" : "primary-button"} disabled={busy || (kind === "public" && !typedOk)}>
          {busy ? "Changing…" : kind === "group" ? "Convert to channel" : kind === "private" ? "Make private" : "Make public"}
        </button>
      </footer>
    </form>
  </ModalDialog>;
}
