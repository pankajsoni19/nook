import { useState } from "react";
import { Bell, BellOff, BellRing, Check, MoreHorizontal, Star, StarOff, Volume2, VolumeX } from "lucide-react";
import type { MembershipPatch } from "../../shared/messages";
import { ModalDialog } from "../files/Dialog";
import { useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { failureText } from "./api";
import { Menu, type MenuItem } from "./Menu";
import { bellState, levelPatch, notifyOptions, type SettingsState } from "./settingsModel";
import { LAYER, SHEET_CLICK_GRACE_MS } from "./layers";

/**
 * Notification level, mute and star (docs/plan/MESSAGES.md §8.5, D1557, D1558): the same choices from
 * the header's bell, a list row's ⋯ (computers) and a long press on a list row (phones, a sheet).
 */

export function settingsItems(state: SettingsState, onChange: (patch: MembershipPatch) => void): MenuItem[] {
  return [
    { id: "levels", separator: true, label: "Notify me about" },
    ...notifyOptions(state).map((option) => ({ id: `level-${option.level}`, label: option.label, radio: true, checked: option.checked, hint: option.isDefault ? "Default" : undefined, onSelect: () => onChange(levelPatch(state.kind, option.level)) })),
    { id: "sep", separator: true },
    state.muted
      ? { id: "unmute", label: "Unmute conversation", icon: Volume2, onSelect: () => onChange({ muted: false }) }
      : { id: "mute", label: "Mute conversation", icon: VolumeX, onSelect: () => onChange({ muted: true }) },
    state.starred
      ? { id: "unstar", label: "Remove from Starred", icon: StarOff, onSelect: () => onChange({ starred: false }) }
      : { id: "star", label: "Star conversation", icon: Star, onSelect: () => onChange({ starred: true }) }
  ];
}

const BELL_ICONS = { muted: BellOff, none: BellOff, all: BellRing, mentions: Bell } as const;
const BELL_TITLES = { muted: "Muted", none: "Notifications: nothing", all: "Notifications: all new messages", mentions: "Notifications: mentions" } as const;

/** The header's bell: its icon says the state; the menu changes it. Errors are said next to it. */
export function BellMenu({ state, onChange }: { state: SettingsState; onChange: (patch: MembershipPatch) => Promise<unknown> }) {
  const [error, setError] = useState<string | null>(null);
  const look = bellState(state);
  const change = (patch: MembershipPatch) => { setError(null); onChange(patch).catch((reason) => setError(failureText(reason, "Could not change it"))); };
  return <>
    <Menu label={`${BELL_TITLES[look]}. Notification settings`} title={`${BELL_TITLES[look]} (notification settings)`} icon={BELL_ICONS[look]} buttonClassName={`msg-icon-button msg-bell${look === "muted" || look === "none" ? " quiet" : ""}`}
      className="msg-bell-menu" items={settingsItems(state, change)} />
    {error && <span className="msg-inline-error msg-header-error" role="alert">{error}</span>}
  </>;
}

/** A list row's ⋯ (shown on hover or focus on a computer). */
export function RowSettingsMenu({ name, state, onChange }: { name: string; state: SettingsState; onChange: (patch: MembershipPatch) => void }) {
  return <Menu label={`Settings for ${name}`} title="Notifications, mute and star" icon={MoreHorizontal} buttonClassName="msg-row-settings" className="msg-row-menu" items={settingsItems(state, onChange)} />;
}

/** The phone's sheet for a list row (a long press): the same choices as 52 px rows. */
export function RowSettingsSheet({ id, name, state, onChange, onClose }: { id: string; name: string; state: SettingsState; onChange: (patch: MembershipPatch) => Promise<unknown>; onClose: () => void }) {
  useHistoryDialogGuard(true, onClose, { layerKey: `${LAYER.rowMenu}:${id}` });
  const [error, setError] = useState<string | null>(null);
  // As the message action sheet (B5): it opens under the finger of a long press, so the click of that finger
  // lifting (on Mute, say) in its first moment is not a choice, and does not close it either.
  const [openedAt] = useState(() => performance.now());
  const settled = () => performance.now() - openedAt >= SHEET_CLICK_GRACE_MS;
  const close = () => { if (settled()) onClose(); };
  const run = (patch: MembershipPatch) => { if (!settled()) return; setError(null); onChange(patch).then(onClose, (reason) => setError(failureText(reason, "Could not change it"))); };
  const items = settingsItems(state, run);
  return <ModalDialog title={name} eyebrow="Conversation" onClose={close} className="msg-dialog msg-action-sheet msg-settings-sheet">
    {error && <p className="file-dialog-error msg-sheet-error" role="alert">{error}</p>}
    <ul className="msg-action-list" role="menu" aria-label={`Settings for ${name}`}>
      {items.map((item) => item.separator ? <li key={item.id} role="separator" className={`msg-sheet-separator${item.label ? "" : " msg-sheet-rule"}`}>{item.label && <span>{item.label}</span>}</li>
        : <li key={item.id} role="none"><button type="button" role={item.radio ? "menuitemradio" : "menuitem"} aria-checked={item.radio ? Boolean(item.checked) : undefined} onClick={item.onSelect}>
          {item.radio ? <span className="msg-menu-check" aria-hidden="true">{item.checked && <Check />}</span> : item.icon ? <item.icon aria-hidden="true" /> : null}
          <span className="msg-menu-label">{item.label}</span>{item.hint && <span className="msg-menu-hint">{item.hint}</span>}
        </button></li>)}
    </ul>
  </ModalDialog>;
}
