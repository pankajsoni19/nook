import { Fragment, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ChannelView, MessageAuthor } from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { Avatar } from "../ui/Avatar";
import { dmCandidates, errorCode, failureText } from "./api";
import { chooseWithBots, DM_LAYER, PICKER_MAX, pickerHint, pickerKeyAction, pickerList, pickerResults, removeChosen } from "./dmModel";

/**
 * "New message" (docs/plan/MESSAGES.md §7.2, D1537): a people picker. Type to search (`/dm-candidates`:
 * a guest finds only people who share a conversation with them, T776), ↑/↓ move, Enter adds the
 * highlighted person as a chip, Backspace in an empty box removes the last chip, and Enter with nothing
 * typed opens the conversation (one person: a DM; several: a group DM; up to 8 others). A history layer:
 * Back closes it. MSG-D (D1573): a "Bots" group (admins and members; the server sends none to viewers
 * and guests): a conversation with a bot is one-to-one, so choosing one takes the people out (and the
 * other way round), saying so. Loaded when first opened.
 */

const BotBadge = () => <span className="msg-bot-badge">BOT</span>;

export function DmPicker({ me, onClose, onOpen }: { me: string; onClose: () => void; onOpen: (userIds: string[]) => Promise<ChannelView> }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${DM_LAYER}:new` });
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<MessageAuthor[]>([]);
  const [people, setPeople] = useState<MessageAuthor[] | null>(null);
  const [bots, setBots] = useState<MessageAuthor[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const withBot = chosen.some((person) => person.kind === "integration");
  const full = chosen.length >= PICKER_MAX;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      dmCandidates(query.trim(), controller.signal).then((result) => { setPeople(result.people.filter((person) => person.id !== me)); setBots(result.bots ?? []); setActive(0); setError(null); },
        (reason) => { if (!controller.signal.aborted) setError(failureText(reason, "Could not search people")); });
    }, query ? 150 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, me]);

  const personResults = pickerResults(people ?? [], chosen);
  const botResults = pickerResults(bots, chosen);
  // Review MSG-D B7: bots first with nothing typed (three, then "Show all"); typing, one list by match quality.
  const [allBots, setAllBots] = useState(false);
  const list = pickerList(personResults, botResults, query, allBots);
  const results = list.order;
  const add = (person: MessageAuthor) => {
    const next = chooseWithBots(chosen, person);
    setChosen(next.chosen);
    setNote(next.note);
    setError(null);
    setQuery("");
    inputRef.current?.focus();
  };
  const open = async (ids = chosen.map((person) => person.id)) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await onOpen(ids); } catch (reason) {
      setError(errorCode(reason) === "BOT_DM_ONE_TO_ONE" ? "A conversation with a bot is one-to-one: take out the others, or the bot." : failureText(reason, "Could not open the conversation"));
      setBusy(false);
    }
  };
  // A person can't be added past the limit; a bot can always replace the choice.
  const blockedOption = (person: MessageAuthor) => full && person.kind !== "integration";
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    // Escape with words typed clears them first; a second Escape closes the dialog.
    if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); return; }
    const action = pickerKeyAction(event.key, { query, results: results.length, chosen: chosen.length, full: full && !botResults.length });
    if (!action) return;
    event.preventDefault();
    if (action === "down") setActive((index) => (index + 1) % results.length);
    else if (action === "up") setActive((index) => (index - 1 + results.length) % results.length);
    else if (action === "add") { const pick = results[Math.min(active, results.length - 1)]!; if (!blockedOption(pick)) add(pick); }
    else if (action === "remove-last") { setChosen((current) => current.slice(0, -1)); setNote(null); }
    else void open();
  };
  const activeIndex = Math.min(active, results.length - 1);
  const option = (person: MessageAuthor, index: number) => {
    const off = blockedOption(person);
    return <li key={person.id} id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex} aria-disabled={off || undefined}
      className={`msg-dm-option${index === activeIndex ? " is-active" : ""}${off ? " is-disabled" : ""}`}
      onMouseDown={(event) => event.preventDefault()} onMouseMove={() => { if (index !== activeIndex) setActive(index); }} onClick={() => { if (!off) add(person); }}>
      <Avatar name={person.name} url={person.avatarUrl} integration={person.kind === "integration"} className="msg-avatar msg-avatar-sm" />
      <span className="msg-dm-option-name">{person.name}</span>
      {person.kind === "integration" && <BotBadge />}
    </li>;
  };

  return <ModalDialog title="New message" eyebrow="Messages" onClose={onClose} busy={busy} variant="sheet" className="msg-dialog msg-dm-picker">
    <div className="msg-dm-to" onClick={() => inputRef.current?.focus()}>
      <span className="msg-dm-to-label">To:</span>
      {chosen.map((person) => <span key={person.id} className="msg-dm-chip">
        <Avatar name={person.name} url={person.avatarUrl} integration={person.kind === "integration"} className="msg-avatar msg-avatar-xs" />
        <span className="msg-dm-chip-name">{person.name}</span>
        {person.kind === "integration" && <BotBadge />}
        <button type="button" aria-label={`Remove ${person.name}`} title={`Remove ${person.name}`} onClick={(event) => { event.stopPropagation(); setChosen((current) => removeChosen(current, person.id)); setNote(null); inputRef.current?.focus(); }}><X /></button>
      </span>)}
      <input ref={inputRef} value={query} autoFocus autoComplete="off" spellCheck={false} role="combobox" aria-expanded={results.length > 0} aria-controls={listId}
        aria-activedescendant={results.length ? `${listId}-${activeIndex}` : undefined} aria-label="Find people"
        placeholder={chosen.length ? (full || withBot ? "" : "Add someone else") : "Type a name"} disabled={busy}
        onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} />
    </div>
    <div className="msg-dm-hint-row">
      <p className={`msg-dm-hint${full ? " msg-dm-hint-full" : ""}`} role={full || note ? "status" : undefined}>{note ?? pickerHint(chosen)}</p>
      {!chosen.length && <button type="button" className="msg-dm-self" onClick={() => { void open([]); }} disabled={busy}>Note to self</button>}
    </div>
    <div className="file-dialog-body msg-sheet-body msg-dm-results">
      {error && <p className="file-dialog-error" role="alert">{error}</p>}
      {!people ? <p className="msg-muted" role="status">Loading…</p>
        : !results.length ? <p className="msg-muted" role="status">{query ? "Nobody matches." : chosen.length ? "Everyone listed is already chosen." : "No one to message yet."}</p>
          : <ul id={listId} role="listbox" aria-label="People and bots" className="msg-dm-list">
            {list.groups.map((group, groupIndex) => {
              const offset = list.groups.slice(0, groupIndex).reduce((sum, item) => sum + item.items.length, 0);
              return <Fragment key={group.label ?? `group-${groupIndex}`}>
                {group.label && <li role="presentation" className="msg-dm-group-label" aria-hidden="true">{group.label}</li>}
                {group.items.map((person, index) => option(person, offset + index))}
                {group.label === "Bots" && list.hiddenBots > 0 && <li role="presentation" className="msg-dm-show-all">
                  <button type="button" className="msg-broadcast-link" onMouseDown={(event) => event.preventDefault()} onClick={() => { setAllBots(true); inputRef.current?.focus(); }}>Show all {list.hiddenBots + group.items.length} bots</button>
                </li>}
              </Fragment>;
            })}
          </ul>}
    </div>
    <footer className="file-dialog-actions">
      <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !chosen.length} onClick={() => { void open(); }}>{busy ? "Opening…" : chosen.length > 1 ? "Start group conversation" : "Open conversation"}</button>
    </footer>
  </ModalDialog>;
}
