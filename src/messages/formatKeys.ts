/**
 * The formatting row's keys and its open state (docs/plan/MESSAGES.md §8.6, D1561): the small part of
 * formatting the composer needs at once. What the buttons write (formatModel.ts) and the row
 * (FormatBar.tsx) load with the row or the first shortcut (review C: they left the Messages chunk).
 */

export const FORMATS = ["bold", "italic", "strike", "code", "link", "bullet", "number", "quote", "codeblock"] as const;
export type FormatKind = typeof FORMATS[number];

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * Slack's shortcuts (D1561): Ctrl/⌘+B, I, Shift+X, Shift+C, K (and Slack's Shift+U), Shift+7, Shift+8,
 * Shift+9. Digits are read from `code` (Shift+7 types "&" on a US keyboard, "/" on a German one). Alt
 * never. Ctrl/⌘+Shift+C is Chrome's and Firefox's element inspector, which takes the key before the
 * page on most systems: it still works where the page gets it, but no tooltip offers it (review C).
 */
export function formatShortcut(event: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }, mac = false): FormatKind | null {
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey) return null;
  const letter = event.key.length === 1 ? event.key.toLowerCase() : "";
  const digit = event.code?.startsWith("Digit") ? event.code.slice(5) : /^[0-9]$/.test(event.key) ? event.key : "";
  if (!event.shiftKey) {
    if (letter === "b") return "bold";
    if (letter === "i") return "italic";
    if (letter === "k") return "link";
    return null;
  }
  if (letter === "x") return "strike";
  if (letter === "c") return "code";
  if (letter === "u") return "link";
  if (digit === "7") return "number";
  if (digit === "8") return "bullet";
  if (digit === "9") return "quote";
  return null;
}

/** The toolbar's shortcut hints ("Ctrl+B", "⌘B"). */
export function shortcutLabel(kind: FormatKind, mac = false): string | null {
  // No hint for code: Ctrl/⌘+Shift+C usually opens the browser's inspector instead (see formatShortcut).
  const keys: Partial<Record<FormatKind, string>> = { bold: "B", italic: "I", strike: "Shift+X", link: "Shift+U", number: "Shift+7", bullet: "Shift+8", quote: "Shift+9" };
  const key = keys[kind];
  if (!key) return null;
  return mac ? `⌘${key.replace("Shift+", "⇧")}` : `Ctrl+${key}`;
}

/** Whether the person keeps the toolbar row open (per person, this browser). */
export const formatBarKey = (userId: string) => `nook.messages.${userId}.formatBar`;
export function readFormatBar(userId: string): boolean {
  try { return localStorage.getItem(formatBarKey(userId)) === "1"; } catch { return false; }
}
export function writeFormatBar(userId: string, open: boolean) {
  try { if (open) localStorage.setItem(formatBarKey(userId), "1"); else localStorage.removeItem(formatBarKey(userId)); } catch { /* storage refused */ }
}
