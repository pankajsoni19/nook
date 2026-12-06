import { defaultNotifyLevel, NOTIFY_LEVELS, type ChannelKind, type MembershipPatch, type NotifyLevel } from "../../shared/messages";

/**
 * Your own settings per conversation (docs/plan/MESSAGES.md §8.5, D1557, D1558). Pure: the bell menu's
 * levels with the default marked, what each choice sends, and how a muted row draws (no bold, no dot;
 * a direct mention still counts, since the server already counts only those for a muted conversation).
 */

export const NOTIFY_LABELS: Record<NotifyLevel, string> = { all: "All new messages", mentions: "Mentions", none: "Nothing" };

export type SettingsState = { kind: ChannelKind; notify: NotifyLevel; notifyIsDefault: boolean; muted: boolean; starred: boolean };

/** The three levels in order, each with whether it is chosen and whether it is the default for this kind. */
export function notifyOptions(state: Pick<SettingsState, "kind" | "notify">): Array<{ level: NotifyLevel; label: string; checked: boolean; isDefault: boolean }> {
  const fallback = defaultNotifyLevel(state.kind);
  return NOTIFY_LEVELS.map((level) => ({ level, label: NOTIFY_LABELS[level], checked: state.notify === level, isDefault: level === fallback }));
}

/** Choosing a level: the default one is sent as `default` (so a later change of the default follows it). */
export function levelPatch(kind: ChannelKind, level: NotifyLevel): MembershipPatch {
  return { notify: level === defaultNotifyLevel(kind) ? "default" : level };
}

/** The header bell's state: muted, quiet (Nothing), every message, or the usual. */
export function bellState(state: Pick<SettingsState, "notify" | "muted">): "muted" | "none" | "all" | "mentions" {
  if (state.muted) return "muted";
  return state.notify;
}

/** How a list row draws (D1557): muted rows are grey, never bold, and keep only a direct-mention count. */
export function rowLook(row: { unread: boolean; mentionCount: number; muted?: boolean }): { bold: boolean; muted: boolean; count: number } {
  const muted = Boolean(row.muted);
  return { bold: !muted && row.unread, muted, count: Math.max(0, row.mentionCount || 0) };
}
