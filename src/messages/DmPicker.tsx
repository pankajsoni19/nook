import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ChannelView, MessageAuthor } from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { Avatar } from "../ui/Avatar";
import { dmCandidates, failureText } from "./api";
import { addChosen, PICKER_MAX, pickerHint, pickerKeyAction, pickerResults, removeChosen } from "./dmModel";

/**
 * "New message" (docs/plan/MESSAGES.md §7.2, D1537): a people picker. Type to search (`/dm-candidates`:
 * a guest finds only people who share a conversation with them, T776), ↑/↓ move, Enter adds the
 * highlighted person as a chip, Backspace in an empty box removes the last chip, and Enter with nothing
 * typed opens the conversation (one person: a DM; several: a group DM; up to 8 others). A history layer:
 * Back closes it.
 */

export const DM_LAYER = "messages.dm";

export function DmPicker({ me, onClose, onOpen }: { me: string; onClose: () => void; onOpen: (userIds: string[]) => Promise<ChannelView> }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${DM_LAYER}:new` });
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<MessageAuthor[]>([]);
  const [people, setPeople] = useState<MessageAuthor[] | null>(null);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const full = chosen.length >= PICKER_MAX;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      dmCandidates(query.trim(), controller.signal).then((result) => { setPeople(result.people.filter((person) => person.id !== me)); setActive(0); setError(null); },
        (reason) => { if (!controller.signal.aborted) setError(failureText(reason, "Could not search people")); });
    }, query ? 150 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, me]);

  const results = pickerResults(people ?? [], chosen);
  const add = (person: MessageAuthor) => {
    setChosen((current) => addChosen(current, person));
    setQuery("");
    inputRef.current?.focus();
  };
  const open = async (ids = chosen.map((person) => person.id)) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await onOpen(ids); } catch (reason) { setError(failureText(reason, "Could not open the conversation")); setBusy(false); }
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    // Escape with words typed clears them first; a second Escape closes the dialog.
    if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); return; }
    const action = pickerKeyAction(event.key, { query, results: results.length, chosen: chosen.length, full });
    if (!action) return;
    event.preventDefault();
    if (action === "down") setActive((index) => (index + 1) % results.length);
    else if (action === "up") setActive((index) => (index - 1 + results.length) % results.length);
    else if (action === "add") add(results[Math.min(active, results.length - 1)]!);
    else if (action === "remove-last") setChosen((current) => current.slice(0, -1));
    else void open();
  };
  const activeIndex = Math.min(active, results.length - 1);

  return <ModalDialog title="New message" eyebrow="Messages" onClose={onClose} busy={busy} variant="sheet" className="msg-dialog msg-dm-picker">
    <div className="msg-dm-to" onClick={() => inputRef.current?.focus()}>
      <span className="msg-dm-to-label">To:</span>
      {chosen.map((person) => <span key={person.id} className="msg-dm-chip">
        <Avatar name={person.name} url={person.avatarUrl} className="msg-avatar msg-avatar-xs" />
        <span className="msg-dm-chip-name">{person.name}</span>
        <button type="button" aria-label={`Remove ${person.name}`} title={`Remove ${person.name}`} onClick={(event) => { event.stopPropagation(); setChosen((current) => removeChosen(current, person.id)); inputRef.current?.focus(); }}><X /></button>
      </span>)}
      <input ref={inputRef} value={query} autoFocus autoComplete="off" spellCheck={false} role="combobox" aria-expanded={results.length > 0} aria-controls={listId}
        aria-activedescendant={results.length && !full ? `${listId}-${activeIndex}` : undefined} aria-label="Find people"
        placeholder={chosen.length ? (full ? "" : "Add someone else") : "Type a name"} disabled={busy}
        onChange={(event) => setQuery(event.target.value)} onKeyDown={onKeyDown} />
    </div>
    <div className="msg-dm-hint-row">
      <p className={`msg-dm-hint${full ? " msg-dm-hint-full" : ""}`} role={full ? "status" : undefined}>{pickerHint(chosen)}</p>
      {!chosen.length && <button type="button" className="msg-dm-self" onClick={() => { void open([]); }} disabled={busy}>Note to self</button>}
    </div>
    <div className="file-dialog-body msg-sheet-body msg-dm-results">
      {error && <p className="file-dialog-error" role="alert">{error}</p>}
      {!people ? <p className="msg-muted" role="status">Loading…</p>
        : !results.length ? <p className="msg-muted" role="status">{query ? "Nobody matches." : chosen.length ? "Everyone listed is already chosen." : "No one to message yet."}</p>
          : <ul id={listId} role="listbox" aria-label="People" className="msg-dm-list">
            {results.map((person, index) => <li key={person.id} id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex} aria-disabled={full || undefined}
              className={`msg-dm-option${index === activeIndex ? " is-active" : ""}${full ? " is-disabled" : ""}`}
              onMouseDown={(event) => event.preventDefault()} onMouseMove={() => { if (index !== activeIndex) setActive(index); }} onClick={() => { if (!full) add(person); }}>
              <Avatar name={person.name} url={person.avatarUrl} className="msg-avatar msg-avatar-sm" />
              <span className="msg-dm-option-name">{person.name}</span>
            </li>)}
          </ul>}
    </div>
    <footer className="file-dialog-actions">
      <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="primary-button" disabled={busy || !chosen.length} onClick={() => { void open(); }}>{busy ? "Opening…" : chosen.length > 1 ? "Start group conversation" : "Open conversation"}</button>
    </footer>
  </ModalDialog>;
}
