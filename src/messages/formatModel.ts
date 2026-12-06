/**
 * The formatting toolbar (docs/plan/MESSAGES.md §8.6, D1561). Pure: each button writes Markdown into
 * the plain, UNCONTROLLED textarea (D1530) around or before the selection, and toggles it off when it
 * is already there; the stored format stays Markdown. Slack's shortcuts map to the same actions.
 */

export const FORMATS = ["bold", "italic", "strike", "code", "link", "bullet", "number", "quote", "codeblock"] as const;
export type FormatKind = typeof FORMATS[number];

export type Selection = { text: string; start: number; end: number };

export const FORMAT_LABELS: Record<FormatKind, string> = {
  bold: "Bold", italic: "Italic", strike: "Strikethrough", code: "Code", link: "Link",
  bullet: "Bulleted list", number: "Numbered list", quote: "Quote", codeblock: "Code block"
};

const MARKERS: Partial<Record<FormatKind, string>> = { bold: "**", italic: "_", strike: "~~", code: "`" };

const clampSelection = ({ text, start, end }: Selection): Selection => {
  const from = Math.max(0, Math.min(start, end, text.length));
  const to = Math.max(from, Math.min(Math.max(start, end), text.length));
  return { text, start: from, end: to };
};

/** Wraps the selection in `marker` (or removes it when the selection is already wrapped, inside or out). */
function toggleWrap(selection: Selection, marker: string): Selection {
  const { text, start, end } = clampSelection(selection);
  const size = marker.length;
  const before = text.slice(Math.max(0, start - size), start);
  const after = text.slice(end, end + size);
  // Wrapped around the selection: `**word**` with `word` selected.
  if (before === marker && after === marker && !(marker === "*" && text[start - size - 1] === "*")) {
    return { text: text.slice(0, start - size) + text.slice(start, end) + text.slice(end + size), start: start - size, end: end - size };
  }
  const inner = text.slice(start, end);
  // Wrapped inside the selection: `**word**` selected whole.
  if (inner.length >= size * 2 && inner.startsWith(marker) && inner.endsWith(marker)) {
    const bare = inner.slice(size, inner.length - size);
    return { text: text.slice(0, start) + bare + text.slice(end), start, end: start + bare.length };
  }
  // Leading or trailing spaces stay outside the markers (`** word**` is not bold in Markdown).
  const lead = inner.length - inner.trimStart().length;
  const trail = inner.length - inner.trimEnd().length;
  const core = inner.slice(lead, inner.length - trail);
  const from = start + lead;
  const wrapped = `${marker}${core}${marker}`;
  const next = text.slice(0, from) + wrapped + text.slice(from + core.length);
  // An empty selection: the caret between the markers, ready to type.
  return { text: next, start: from + size, end: from + size + core.length };
}

/** The selected lines' bounds: from the start of the first line to the end of the last. */
function lineBounds(text: string, start: number, end: number): { from: number; to: number } {
  const from = text.lastIndexOf("\n", start - 1) + 1;
  // A selection ending just after a newline does not take the next line.
  const stop = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const next = text.indexOf("\n", stop);
  return { from, to: next < 0 ? text.length : next };
}

const BULLET = /^(\s*)[-*+] /;
const NUMBER = /^(\s*)\d{1,9}[.)] /;
const QUOTE = /^> ?/;

/** Prefixes each selected line (a list or a quote), or removes the prefix when every non-empty line has it. */
function toggleLines(selection: Selection, kind: "bullet" | "number" | "quote"): Selection {
  const { text, start, end } = clampSelection(selection);
  const { from, to } = lineBounds(text, start, end);
  const lines = text.slice(from, to).split("\n");
  const pattern = kind === "bullet" ? BULLET : kind === "number" ? NUMBER : QUOTE;
  const filled = lines.filter((line) => line.trim() !== "");
  const on = filled.length > 0 && filled.every((line) => pattern.test(line));
  let counter = 0;
  const changed = lines.map((line) => {
    if (on) return line.replace(pattern, kind === "quote" ? "" : "$1");
    if (line.trim() === "" && lines.length > 1) return line;
    // A line that has another list's marker swaps it (a bulleted list made numbered).
    const bare = kind === "quote" ? line : line.replace(kind === "bullet" ? NUMBER : BULLET, "$1");
    counter += 1;
    return kind === "bullet" ? `- ${bare}` : kind === "number" ? `${counter}. ${bare}` : `> ${bare}`;
  });
  const block = changed.join("\n");
  const next = text.slice(0, from) + block + text.slice(to);
  // One line with nothing selected: the caret after the new prefix (or where it was, minus the removed one).
  if (lines.length === 1 && start === end) {
    const shift = block.length - lines[0]!.length;
    const caret = Math.max(from, start + shift);
    return { text: next, start: caret, end: caret };
  }
  return { text: next, start: from, end: from + block.length };
}

/** Fences the selected lines as a code block, or removes the fences around them. */
function toggleCodeBlock(selection: Selection): Selection {
  const { text, start, end } = clampSelection(selection);
  const { from, to } = lineBounds(text, start, end);
  const block = text.slice(from, to);
  // Already fenced: the line before is ``` and the line after is ```.
  const prevStart = text.lastIndexOf("\n", from - 2) + 1;
  const previous = from > 0 ? text.slice(prevStart, from - 1) : null;
  const nextEnd = text.indexOf("\n", to + 1);
  const following = to < text.length ? text.slice(to + 1, nextEnd < 0 ? text.length : nextEnd) : null;
  if (previous !== null && following !== null && /^```\w*$/.test(previous.trim()) && following.trim() === "```") {
    const after = nextEnd < 0 ? text.length : nextEnd;
    const next = text.slice(0, prevStart) + block + text.slice(after);
    return { text: next, start: prevStart, end: prevStart + block.length };
  }
  if (block.startsWith("```") && block.trimEnd().endsWith("```") && block.includes("\n")) {
    const inner = block.replace(/^```\w*\n/, "").replace(/\n```\s*$/, "");
    return { text: text.slice(0, from) + inner + text.slice(to), start: from, end: from + inner.length };
  }
  // Fences on their own lines (a newline added before when the block does not start a line).
  const head = from > 0 && text[from - 1] !== "\n" ? "\n" : "";
  const fenced = `${head}\`\`\`\n${block}\n\`\`\``;
  const next = text.slice(0, from) + fenced + text.slice(to);
  const inner = from + head.length + 4;
  return { text: next, start: inner, end: inner + block.length };
}

/** A link's address is safe to write: http(s) or mailto, as the renderer allows; a bare host gets https. */
export function normalizeLinkUrl(raw: string): { url: string | null; problem: string | null } {
  const value = raw.trim();
  if (!value) return { url: null, problem: "Enter an address" };
  if (/\s/.test(value)) return { url: null, problem: "An address has no spaces" };
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`;
  let parsed: URL;
  try { parsed = new URL(withScheme); } catch { return { url: null, problem: "That is not a web address" }; }
  if (!["http:", "https:", "mailto:"].includes(parsed.protocol)) return { url: null, problem: "Use an http, https or mailto address" };
  if (parsed.protocol !== "mailto:" && !parsed.hostname.includes(".") && parsed.hostname !== "localhost") return { url: null, problem: "That is not a web address" };
  return { url: withScheme.replace(/[()]/g, (char) => encodeURIComponent(char)), problem: null };
}

/** `[text](url)` over the selection (the address as text when nothing is selected); the caret after it. */
export function insertLink(selection: Selection, url: string): Selection {
  const { text, start, end } = clampSelection(selection);
  const label = text.slice(start, end).replace(/[[\]]/g, "").replace(/\n+/g, " ") || url;
  const link = `[${label}](${url})`;
  const next = text.slice(0, start) + link + text.slice(end);
  const caret = start + link.length;
  return { text: next, start: caret, end: caret };
}

/** One toolbar action on the textarea's text and selection. `link` needs `insertLink` (it asks for the address). */
export function applyFormat(selection: Selection, kind: Exclude<FormatKind, "link">): Selection {
  const marker = MARKERS[kind];
  if (marker) {
    const { text, start, end } = clampSelection(selection);
    // Code over several lines is a code block (inline code cannot span lines).
    if (kind === "code" && text.slice(start, end).includes("\n")) return toggleCodeBlock(selection);
    return toggleWrap(selection, marker);
  }
  if (kind === "codeblock") return toggleCodeBlock(selection);
  return toggleLines(selection, kind as "bullet" | "number" | "quote");
}

/** Whether the selection already carries a format (the toolbar shows it pressed). */
export function formatActive(selection: Selection, kind: FormatKind): boolean {
  const { text, start, end } = clampSelection(selection);
  const marker = MARKERS[kind];
  if (marker) {
    const inner = text.slice(start, end);
    if (inner.length >= marker.length * 2 && inner.startsWith(marker) && inner.endsWith(marker)) return true;
    return start >= marker.length && text.slice(start - marker.length, start) === marker && text.slice(end, end + marker.length) === marker;
  }
  if (kind === "bullet" || kind === "number" || kind === "quote") {
    const { from, to } = lineBounds(text, start, end);
    const lines = text.slice(from, to).split("\n").filter((line) => line.trim() !== "");
    const pattern = kind === "bullet" ? BULLET : kind === "number" ? NUMBER : QUOTE;
    return lines.length > 0 && lines.every((line) => pattern.test(line));
  }
  return false;
}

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
