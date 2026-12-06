import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, type LucideIcon } from "lucide-react";
import "../ui/workspace.css";

/**
 * A small menu button for Messages (the composer's attach menu, the header's bell, a list row's ⋯):
 * the app's `.ui-menu` popover with plain items, radio items (a notification level, with a "default"
 * marker) and separators. Keys as MoreMenu's: ↑/↓/Home/End move, Enter or Space picks, Escape and a
 * click outside close and give focus back to the button.
 */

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
  return <div ref={rootRef} className={`ui-menu-root msg-menu-root${className ? ` ${className}` : ""}`}>
    <button ref={buttonRef} type="button" className={buttonClassName} aria-label={label} title={title ?? label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onMouseDown={(event) => { if (placement === "above") event.preventDefault(); }}
      onClick={() => setOpen(!open)} onKeyDown={(event) => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
      <Icon aria-hidden="true" />{children}
    </button>
    {open && <ul id={menuId} className={`ui-menu msg-menu${placement === "above" ? " msg-menu-above" : ""}`} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {items.map((item) => item.separator ? <li key={item.id} role="separator" className={`msg-menu-separator${item.label ? " msg-menu-heading" : ""}`}>{item.label && <span>{item.label}</span>}</li>
        : <li key={item.id} role="none">
          <button type="button" role={item.radio ? "menuitemradio" : item.checked !== undefined ? "menuitemcheckbox" : "menuitem"} aria-checked={item.checked === undefined ? undefined : item.checked}
            className={`ui-menu-item msg-menu-item${item.danger ? " danger" : ""}`} disabled={item.disabled} onClick={() => { setOpen(false); item.onSelect(); }}>
            {item.radio ? <span className="msg-menu-check" aria-hidden="true">{item.checked && <Check />}</span> : item.icon ? <item.icon aria-hidden="true" /> : null}
            <span className="msg-menu-label">{item.label}</span>
            {item.hint && <span className="msg-menu-hint">{item.hint}</span>}
          </button>
        </li>)}
    </ul>}
  </div>;
}
