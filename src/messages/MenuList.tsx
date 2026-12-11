import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check } from "lucide-react";
import type { MenuItem } from "./Menu";

/**
 * MSG-I (D1617): an open Messages menu's list (Menu.tsx keeps the button, its state and the click
 * outside), loaded on first use: fetched at idle with Messages and when a pointer or focus reaches a
 * menu button, so it is there before the click. A popover over the page: nothing moves when it arrives.
 * Imports nothing of the Messages chunk but a type.
 */

type Entry = { kind: "item"; item: Exclude<MenuItem, { separator: true }> } | { kind: "separator"; item: Extract<MenuItem, { separator: true }> } | { kind: "group"; label: string; items: Array<Exclude<MenuItem, { separator: true }>> };

/** Items in order, with each run of radio items as one labelled group. */
function entriesOf(items: readonly MenuItem[]): Entry[] {
  const entries: Entry[] = [];
  let heading: string | null = null;
  for (const item of items) {
    if (item.separator) { entries.push({ kind: "separator", item }); heading = item.label ?? null; continue; }
    const last = entries.at(-1);
    if (item.radio && last?.kind === "group") last.items.push(item);
    else if (item.radio) entries.push({ kind: "group", label: heading ?? "Options", items: [item] });
    else entries.push({ kind: "item", item });
  }
  return entries;
}

export function MenuList({ id, label, items, placement, onClose, onLeave }: {
  id: string;
  label: string;
  items: readonly MenuItem[];
  placement: "below" | "above";
  /** Closes and gives focus back to the button (Escape, a pick). */
  onClose: () => void;
  /** Closes without moving focus (Tab). */
  onLeave: () => void;
}) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => { ref.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus(); }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => { event.preventDefault(); buttons[(index + buttons.length) % buttons.length]?.focus(); };
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(buttons.length - 1);
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
    else if (event.key === "Tab") onLeave();
  };
  // A pick gives focus back to the button first (what it opens, a sheet or the file picker, then takes it).
  const row = (item: Exclude<MenuItem, { separator: true }>) => <li key={item.id} role="none">
    <button type="button" role={item.radio ? "menuitemradio" : item.checked !== undefined ? "menuitemcheckbox" : "menuitem"} aria-checked={item.checked === undefined ? undefined : item.checked}
      className={`ui-menu-item msg-menu-item${item.danger ? " danger" : ""}`} disabled={item.disabled} onClick={() => { onClose(); item.onSelect(); }}>
      {item.radio ? <span className="msg-menu-check" aria-hidden="true">{item.checked && <Check />}</span> : item.icon ? <item.icon aria-hidden="true" /> : null}
      <span className="msg-menu-label">{item.label}</span>
      {item.hint && <span className="msg-menu-hint">{item.hint}</span>}
    </button>
  </li>;
  return <ul ref={ref} id={id} className={`ui-menu msg-menu${placement === "above" ? " msg-menu-above" : ""}`} role="menu" aria-label={label} onKeyDown={onKeyDown}>
    {entriesOf(items).map((entry) => entry.kind === "separator"
      ? <li key={entry.item.id} role="separator" className={`msg-menu-separator${entry.item.label ? " msg-menu-heading" : ""}`}>{entry.item.label && <span>{entry.item.label}</span>}</li>
      : entry.kind === "group" ? <li key={`group:${entry.items[0]!.id}`} role="none"><ul role="group" aria-label={entry.label} className="msg-menu-group">{entry.items.map(row)}</ul></li>
        : row(entry.item))}
  </ul>;
}
