import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, type LucideIcon } from "lucide-react";
import "../ui/workspace.css";

/**
 * A small menu button for Messages (the composer's attach menu, the header's bell, a list row's ⋯):
 * the app's `.ui-menu` popover with plain items, radio items (a notification level, with a "default"
 * marker) and separators. Keys as MoreMenu's: ↑/↓/Home/End move, Enter or Space picks, Escape and a
 * click outside close and give focus back to the button; so does a pick (review C). Radio items sit in
 * a group named by the heading above them (or "Options").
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

export type MenuItem =
  | { id: string; label: string; icon?: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean; checked?: boolean; hint?: string; radio?: boolean; separator?: false }
  | { id: string; separator: true; label?: string };

export function Menu({ label, title, icon: Icon, items, className, buttonClassName = "msg-icon-button", placement = "below", children, open: forced, onOpenChange }: {
  label: string;
  title?: string;
  icon: LucideIcon;
  items: readonly MenuItem[];
  className?: string;
  buttonClassName?: string;
  /** Where the list opens: below the button (headers) or above it (the composer). */
  placement?: "below" | "above";
  /** Extra content in the button after the icon (a count). */
  children?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = forced ?? ownOpen;
  const setOpen = (next: boolean) => { setOwnOpen(next); onOpenChange?.(next); };
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    rootRef.current?.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus();
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", onPointer);
    return () => window.removeEventListener("pointerdown", onPointer);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { setOpen(false); buttonRef.current?.focus({ preventScroll: true }); };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)'));
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const move = (index: number) => { event.preventDefault(); buttons[(index + buttons.length) % buttons.length]?.focus(); };
    if (event.key === "ArrowDown") move(at + 1);
    else if (event.key === "ArrowUp") move(at - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(buttons.length - 1);
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    else if (event.key === "Tab") setOpen(false);
  };
  // A pick gives focus back to the button first (what it opens, a sheet or the file picker, then takes it).
  const row = (item: Exclude<MenuItem, { separator: true }>) => <li key={item.id} role="none">
    <button type="button" role={item.radio ? "menuitemradio" : item.checked !== undefined ? "menuitemcheckbox" : "menuitem"} aria-checked={item.checked === undefined ? undefined : item.checked}
      className={`ui-menu-item msg-menu-item${item.danger ? " danger" : ""}`} disabled={item.disabled} onClick={() => { close(); item.onSelect(); }}>
      {item.radio ? <span className="msg-menu-check" aria-hidden="true">{item.checked && <Check />}</span> : item.icon ? <item.icon aria-hidden="true" /> : null}
      <span className="msg-menu-label">{item.label}</span>
      {item.hint && <span className="msg-menu-hint">{item.hint}</span>}
    </button>
  </li>;
  return <div ref={rootRef} className={`ui-menu-root msg-menu-root${className ? ` ${className}` : ""}`}>
    <button ref={buttonRef} type="button" className={buttonClassName} aria-label={label} title={title ?? label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onMouseDown={(event) => { if (placement === "above") event.preventDefault(); }}
      onClick={() => setOpen(!open)} onKeyDown={(event) => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
      <Icon aria-hidden="true" />{children}
    </button>
    {open && <ul id={menuId} className={`ui-menu msg-menu${placement === "above" ? " msg-menu-above" : ""}`} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {entriesOf(items).map((entry) => entry.kind === "separator"
        ? <li key={entry.item.id} role="separator" className={`msg-menu-separator${entry.item.label ? " msg-menu-heading" : ""}`}>{entry.item.label && <span>{entry.item.label}</span>}</li>
        : entry.kind === "group" ? <li key={`group:${entry.items[0]!.id}`} role="none"><ul role="group" aria-label={entry.label} className="msg-menu-group">{entry.items.map(row)}</ul></li>
          : row(entry.item))}
    </ul>}
  </div>;
}
