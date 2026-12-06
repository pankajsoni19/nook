/**
 * Search operators in the client (docs/plan/MESSAGES.md §8.6, D1560). Pure. The server parses them;
 * here the search field finds the word being typed, suggests operators and their values, writes a
 * pick into the text, and the two filter pickers read and write `in:` / `from:` in the query string
 * itself (one source of truth: the words in the field). Operators stay plain text in the field: easy
 * to edit with the keyboard, the same in ⌘K and in a pasted link.
 */

/** The operators, for the suggestion list and the help popover. */
export const OPERATORS = [
  { operator: "in:", example: "in:#general", help: "In a channel, or in:@person for your direct message with them" },
  { operator: "from:", example: "from:@Asha", help: "Written by someone; from:me for your own" },
  { operator: "has:", example: "has:file", help: "has:file, has:link, has:pin or has:reaction" },
  { operator: "before:", example: "before:2026-12-01", help: "Before a day (YYYY-MM-DD, today, yesterday)" },
  { operator: "after:", example: "after:yesterday", help: "After a day" },
  { operator: "on:", example: "on:today", help: "On a day" },
  { operator: "is:", example: "is:thread", help: "In a thread (a thread's first message or a reply)" }
] as const;

export const HAS_VALUES = ["file", "link", "pin", "reaction"] as const;
export const DATE_VALUES = ["today", "yesterday"] as const;

/** The word at the caret: where it starts and ends, and its operator name and value when it has one. */
export type Token = { start: number; end: number; text: string; operator: string | null; value: string };

/** The word around `caret` (a quoted value counts as part of its word). */
export function tokenAt(text: string, caret: number): Token {
  const at = Math.max(0, Math.min(caret, text.length));
  let start = at;
  let quotes = 0;
  for (let index = 0; index < at; index += 1) if (text[index] === "\"") quotes += 1;
  // Inside an open quote: back to the operator before it.
  if (quotes % 2 === 1) start = text.lastIndexOf("\"", at - 1);
  while (start > 0 && !/\s/.test(text[start - 1]!)) start -= 1;
  let end = at;
  while (end < text.length && !/\s/.test(text[end]!) && quotes % 2 === 0) end += 1;
  const word = text.slice(start, end);
  const match = /^([A-Za-z]+):(.*)$/s.exec(word.slice(0, at - start));
  return { start, end, text: word, operator: match ? match[1]!.toLowerCase() : null, value: match ? match[2]! : "" };
}

export type Suggestion = { key: string; label: string; detail?: string; insert: string; private?: boolean; remote?: boolean };

/**
 * What the list offers for the word being typed: operator names for a bare word that starts one
 * ("ha" → `has:`), fixed values for `has:`, `is:` and the dates, and nothing for `in:` / `from:`
 * (their values come from the server: `remote` says to ask it).
 */
export function localSuggestions(token: Token): { items: Suggestion[]; remote: boolean } {
  if (token.operator === null) {
    const word = token.text.toLowerCase();
    if (!word || word.length > 6 || /[^a-z]/.test(word)) return { items: [], remote: false };
    return { items: OPERATORS.filter((item) => item.operator.startsWith(word) && item.operator !== `${word}:`).map((item) => ({ key: item.operator, label: item.operator, detail: item.help, insert: item.operator === "is:" ? "is:thread" : item.operator })), remote: false };
  }
  const value = token.value.toLowerCase();
  switch (token.operator) {
    case "has": return { items: HAS_VALUES.filter((item) => item.startsWith(value) && item !== value).map((item) => ({ key: `has:${item}`, label: `has:${item}`, insert: `has:${item}` })), remote: false };
    case "is": return { items: "thread".startsWith(value) && value !== "thread" ? [{ key: "is:thread", label: "is:thread", insert: "is:thread" }] : [], remote: false };
    case "before": case "after": case "on":
      return { items: DATE_VALUES.filter((item) => item.startsWith(value) && item !== value).map((item) => ({ key: `${token.operator}:${item}`, label: `${token.operator}:${item}`, detail: "or a day as YYYY-MM-DD", insert: `${token.operator}:${item}` })), remote: false };
    case "in": case "from": return { items: [], remote: true };
    default: return { items: [], remote: false };
  }
}

/** Writes a pick over the word being typed, with one space after it; returns the text and the caret. */
export function applySuggestion(text: string, token: Token, insert: string): { text: string; caret: number } {
  // A bare operator name stays open for its value (no space after `in:`).
  const open = insert.endsWith(":");
  const after = text.slice(token.end);
  const spacer = open || after.startsWith(" ") ? "" : " ";
  const next = `${text.slice(0, token.start)}${insert}${spacer}${after}`;
  return { text: next, caret: token.start + insert.length + (open ? 0 : 1) };
}

/** A person's name as an operator value: bare when it has no spaces, else quoted (`from:"@Priya Patel"`). */
export function personOperator(operator: "in" | "from", name: string): string {
  const clean = name.replace(/"/g, "").trim();
  return /\s/.test(clean) ? `${operator}:"@${clean}"` : `${operator}:@${clean}`;
}

const TOKENS = /([A-Za-z]+):(?:([#@]?)"([^"]{0,120})"|(\S{1,200}))|("[^"]{0,200}"|\S+)/g;

/** The query's words and operators, in order (as the server splits them). */
export function splitQuery(q: string): Array<{ raw: string; operator: string | null; value: string }> {
  return [...q.matchAll(TOKENS)].map((match) => {
    const [raw, name, sigil, quoted, bare] = match;
    if (name === undefined) return { raw, operator: null, value: raw };
    return { raw, operator: name.toLowerCase(), value: quoted !== undefined ? `${sigil ?? ""}${quoted}` : bare ?? "" };
  });
}

/** The first value of an operator in the query (`in`, `from`), or null. */
export function readOperator(q: string, operator: "in" | "from"): string | null {
  return splitQuery(q).find((part) => part.operator === operator)?.raw ?? null;
}

/**
 * Sets (or removes, with null) an operator in the query: every `in:` (or `from:`) goes and the new one
 * is added at the end; the other words keep their order.
 */
export function setOperator(q: string, operator: "in" | "from", raw: string | null): string {
  const kept = splitQuery(q).filter((part) => part.operator !== operator).map((part) => part.raw);
  if (raw) kept.push(raw);
  return kept.join(" ");
}

/** Whether a query is only operators (the server then answers with plain-text starts as snippets). */
export const operatorsOnly = (q: string) => {
  const parts = splitQuery(q);
  return parts.length > 0 && parts.every((part) => part.operator !== null && ["in", "from", "has", "before", "after", "on", "is"].includes(part.operator));
};

/** The words a hit's snippet highlights: the query without its operators. */
export const plainWords = (q: string) => splitQuery(q).filter((part) => part.operator === null || !["in", "from", "has", "before", "after", "on", "is"].includes(part.operator)).map((part) => part.raw).join(" ");

/**
 * The suggestion list's keys (the same rules as Messages' other lists): ↓/↑ move (wrapping), Enter or
 * Tab pick, Escape closes; anything else is typing.
 */
export function suggestKeyAction(key: string, state: { open: boolean; count: number }): "down" | "up" | "pick" | "close" | null {
  if (!state.open) return null;
  if (key === "Escape") return "close";
  if (!state.count) return null;
  if (key === "ArrowDown") return "down";
  if (key === "ArrowUp") return "up";
  if (key === "Enter" || key === "Tab") return "pick";
  return null;
}
