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
    // `from:me` is offered here (the server's list is other people's names): first when "me" is typed.
    case "from": return { items: "me".startsWith(value.replace(/^@/, "")) && value !== "me" ? [{ key: "from:me", label: "from:me", detail: "Your own messages", insert: "from:me" }] : [], remote: true };
    case "in": return { items: [], remote: true };
    default: return { items: [], remote: false };
  }
}

const bareValue = (value: string) => value.toLowerCase().replace(/^["#@]+|"$/g, "").replace(/^[#@]/, "").trim();
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/;

/** Whether the value typed is already a whole value (`me`, `today`, `yesterday`, a date): Enter searches it as it is. */
export const completeAsTyped = (token: Token) => {
  const value = bareValue(token.value);
  return value === "me" && token.operator === "from" || (["before", "after", "on"].includes(token.operator ?? "") && (value === "today" || value === "yesterday" || DATE_VALUE.test(value)));
};

/**
 * The list's order (review C B1): a value that is complete as typed first (`from:me`, `from:@Mo`
 * when "Mo" is a name exactly), then values that start with what was typed, then the rest, each group
 * as the server ordered it. `from:me` typed never shows "Montgomery" first.
 */
export function rankSuggestions(items: readonly Suggestion[], token: Token): Suggestion[] {
  const typed = bareValue(token.value);
  if (!typed) return [...items];
  const rank = (item: Suggestion) => {
    const value = bareValue(item.insert.replace(/^[A-Za-z]+:/, ""));
    const label = bareValue(item.label);
    if (value === typed || label === typed) return 0;
    if (value.startsWith(typed) || label.startsWith(typed)) return 1;
    return 2;
  };
  return items.map((item, index) => ({ item, index, rank: rank(item) })).sort((left, right) => left.rank - right.rank || left.index - right.index).map((entry) => entry.item);
}

/**
 * What the search page says about operators it cannot use (review C B1): a date operator without a
 * date, `has:` and `is:` with a value they do not take. Never about `in:` or `from:` naming something:
 * that must not confirm or deny it exists (T785); an empty page says "Nothing matches in:#nope".
 */
export function operatorProblems(q: string): string[] {
  const problems: string[] = [];
  for (const part of splitQuery(q)) {
    if (part.operator === null) continue;
    const value = part.value.toLowerCase();
    if (["before", "after", "on"].includes(part.operator) && value && !(value === "today" || value === "yesterday" || DATE_VALUE.test(value))) problems.push(`${part.operator}: needs a date like 2026-12-01, today or yesterday.`);
    else if (part.operator === "has" && value && !(HAS_VALUES as readonly string[]).includes(value)) problems.push(`has: takes file, link, pin or reaction.`);
    else if (part.operator === "is" && value && value !== "thread") problems.push("is: takes thread.");
  }
  return [...new Set(problems)];
}

/** The `in:` and `from:` operators of a query as typed ("in:#nope from:@Bo"), for "Nothing matches …". */
export const nameFilters = (q: string) => splitQuery(q).filter((part) => (part.operator === "in" || part.operator === "from") && part.value).map((part) => part.raw);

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
 * The suggestion list's keys (review C B1): no row is highlighted until ↓/↑ moves to one (wrapping);
 * Enter then picks it, and with none highlighted Enter searches the field as typed (`from:me` stays
 * `from:me`). Tab picks the highlighted row, else the first. Escape closes; anything else is typing.
 */
export function suggestKeyAction(key: string, state: { open: boolean; count: number; active?: number }): "down" | "up" | "pick" | "close" | null {
  if (!state.open) return null;
  if (key === "Escape") return "close";
  if (!state.count) return null;
  if (key === "ArrowDown") return "down";
  if (key === "ArrowUp") return "up";
  if (key === "Tab") return "pick";
  if (key === "Enter") return (state.active ?? 0) >= 0 ? "pick" : null;
  return null;
}
