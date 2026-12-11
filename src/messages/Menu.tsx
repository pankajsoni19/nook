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

let menuListImport = () => import("./MenuList");
/** Test hook: how the list is imported (null restores it). */
export const setMenuListImportForTests = (load: typeof menuListImport | null) => { menuListImport = load ?? (() => import("./MenuList")); };
type ListProps = Parameters<typeof import("./MenuList").MenuList>[0];
// MSG-J (D1620): until the list's code is there, a menu-shaped box with one "Loading…" row stands in its place.
const MenuList = lazyPart("menulist", () => menuListImport().then((module) => module.MenuList), false, (props: ListProps) => <MenuLoading {...props} />);
warmLater(MenuList.preload);

/**
 * MSG-J (D1620): the open menu while its list loads: the same box (the id `aria-controls` names), one
 * "Loading…" row, and the focus, so Escape closes it and gives focus back to the button; the list,
 * when it arrives, puts focus on its first item.
 */
function MenuLoading({ id, label, placement, onClose, onLeave }: ListProps) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return <ul ref={ref} id={id} tabIndex={-1} className={`ui-menu msg-menu msg-menu-loading${placement === "above" ? " msg-menu-above" : ""}`} role="menu" aria-label={label} aria-busy="true"
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      else if (event.key === "Tab") onLeave();
    }}>
    <li role="none"><span className="ui-menu-item msg-menu-item" role="menuitem" aria-disabled="true"><span className="msg-menu-label">Loading…</span></span></li>
  </ul>;
}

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
