import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { lazyPart, warmLater } from "./lazyPart";
import "../ui/workspace.css";

/**
 * A small menu button for Messages (the composer's attach menu, the header's bell, a list row's ⋯):
 * the app's `.ui-menu` popover with plain items, radio items (a notification level, with a "default"
 * marker) and separators. Keys as MoreMenu's: ↑/↓/Home/End move, Enter or Space picks, Escape and a
 * click outside close and give focus back to the button; so does a pick (review C). Radio items sit in
 * a group named by the heading above them (or "Options").
 *
 * MSG-I (D1617): the open list is a part (MenuList.tsx), fetched at idle and when a pointer or focus
 * reaches the button; the button, its state and the click outside stay here.
 */

export type MenuItem =
  | { id: string; label: string; icon?: LucideIcon; onSelect: () => void; danger?: boolean; disabled?: boolean; checked?: boolean; hint?: string; radio?: boolean; separator?: false }
  | { id: string; separator: true; label?: string };

const MenuList = lazyPart("menulist", () => import("./MenuList").then((module) => module.MenuList));
warmLater(MenuList.preload);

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
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", onPointer);
    return () => window.removeEventListener("pointerdown", onPointer);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => { setOpen(false); buttonRef.current?.focus({ preventScroll: true }); };
  const warm = () => { void MenuList.preload(); };
  return <div ref={rootRef} className={`ui-menu-root msg-menu-root${className ? ` ${className}` : ""}`}>
    <button ref={buttonRef} type="button" className={buttonClassName} aria-label={label} title={title ?? label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onMouseDown={(event) => { if (placement === "above") event.preventDefault(); }} onPointerEnter={warm} onFocus={warm}
      onClick={() => setOpen(!open)} onKeyDown={(event) => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
      <Icon aria-hidden="true" />{children}
    </button>
    {open && <Suspense fallback={null}><MenuList id={menuId} label={label} items={items} placement={placement} onClose={close} onLeave={() => setOpen(false)} /></Suspense>}
  </div>;
}
