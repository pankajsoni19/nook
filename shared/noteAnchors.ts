/**
 * Comment anchors on notes (docs/plan/NOTE_COMMENTS.md §3, D1431–D1432): a stored quote with up to 64
 * characters of context on each side (the W3C Web Annotation "TextQuoteSelector" shape), matched
 * again on every render against the text the reader is shown. The note's text is never changed by a
 * comment. Pure functions, shared by the client and the tests; no fuzzy matching: when the exact
 * quote is gone, the anchor is orphaned (null) and the thread keeps its quote (D1434).
 *
 * `text` is the note's plain text as the reader has it, block boundaries as whitespace (any run of
 * whitespace counts as one space). Matching is on whitespace-collapsed text with a map back to the
 * original offsets.
 */

export const ANCHOR_QUOTE_MAX = 1000;
export const ANCHOR_CONTEXT_MAX = 64;

export type NoteAnchor = { quote: string; prefix: string; suffix: string };
export type AnchorRange = { start: number; end: number };

/** Exactly the code units JavaScript's `\s` matches. */
function isWhitespace(code: number) {
  if (code <= 0x20) return code === 0x20 || (code >= 0x09 && code <= 0x0d);
  if (code < 0xa0) return false;
  return code === 0xa0 || code === 0x1680 || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029
    || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff;
}

/**
 * A text with every whitespace run as one space, and the maps between its offsets and the original's.
 * Made once per text (collapseText) and reused by every anchor located in it (review M1): a note's
 * anchors are matched on each edit, so this is linear and builds no string one character at a time.
 */
export type CollapsedText = {
  /** The text with every whitespace run as one space. */
  text: string;
  /** For each character of `text`, its offset in the original. */
  toOriginal: Int32Array;
  /** For each original offset (0…length), the collapsed offset where that character would start. */
  fromOriginal: Int32Array;
};

export function collapseText(text: string): CollapsedText {
  const parts: string[] = [];
  const toOriginal = new Int32Array(text.length);
  const fromOriginal = new Int32Array(text.length + 1);
  let length = 0;
  let runStart = 0;
  let inSpace = false;
  for (let index = 0; index < text.length; index += 1) {
    fromOriginal[index] = length;
    if (isWhitespace(text.charCodeAt(index))) {
      if (inSpace) continue;
      if (index > runStart) parts.push(text.slice(runStart, index));
      parts.push(" ");
      inSpace = true;
    } else if (inSpace) {
      inSpace = false;
      runStart = index;
    }
    toOriginal[length] = index;
    length += 1;
  }
  if (!inSpace && text.length > runStart) parts.push(text.slice(runStart));
  fromOriginal[text.length] = length;
  return { text: parts.join(""), toOriginal: toOriginal.subarray(0, length), fromOriginal };
}

/** Whitespace runs as one space (no trim): how prefixes and suffixes are compared. */
export const collapseWhitespace = (value: string) => value.replace(/\s+/g, " ");

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The first `max` characters, never ending inside a surrogate pair. */
function headOf(value: string, max: number) {
  if (value.length <= max) return value;
  const cut = isHighSurrogate(value.charCodeAt(max - 1)) ? max - 1 : max;
  return value.slice(0, cut);
}

/** The last `max` characters, never starting inside a surrogate pair. */
function tailOf(value: string, max: number) {
  if (value.length <= max) return value;
  const from = value.length - max;
  return value.slice(isLowSurrogate(value.charCodeAt(from)) ? from + 1 : from);
}

/**
 * An anchor as stored: the quote whitespace-collapsed and trimmed, at most 1000 characters (a longer
 * one keeps its first 1000); the prefix's last and the suffix's first 64 characters, collapsed. Null
 * when no quote is left.
 */
export function normalizeAnchor(input: { quote: string; prefix?: string | null; suffix?: string | null }): NoteAnchor | null {
  const quote = headOf(collapseWhitespace(input.quote).trim(), ANCHOR_QUOTE_MAX).trimEnd();
  if (!quote) return null;
  return {
    quote,
    prefix: tailOf(collapseWhitespace(input.prefix ?? ""), ANCHOR_CONTEXT_MAX),
    suffix: headOf(collapseWhitespace(input.suffix ?? ""), ANCHOR_CONTEXT_MAX)
  };
}

/** How many characters at the end of `a` and the end of `b` agree. */
function commonTail(a: string, b: string) {
  let count = 0;
  while (count < a.length && count < b.length && a[a.length - 1 - count] === b[b.length - 1 - count]) count += 1;
  return count;
}

/** How many characters at the start of `a` and the start of `b` agree. */
function commonHead(a: string, b: string) {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count += 1;
  return count;
}

/**
 * Where the anchor sits in `text` (original offsets, `end` exclusive), or null when its quote is not
 * there. Every occurrence of the quote is scored by how much of the prefix (from its end) and the
 * suffix (from its start) agree with the text around it; the best score wins, ties go to the first.
 */
export function locateAnchor(text: string, anchor: { quote: string; prefix?: string | null; suffix?: string | null }): AnchorRange | null {
  return locateAnchorIn(collapseText(text), anchor);
}

/** locateAnchor over a text collapsed once (collapseText), for locating many anchors in one text. */
export function locateAnchorIn(collapsed: CollapsedText, anchor: { quote: string; prefix?: string | null; suffix?: string | null }): AnchorRange | null {
  const normal = normalizeAnchor(anchor);
  if (!normal) return null;
  const haystack = collapsed.text;
  let best: { at: number; score: number } | null = null;
  for (let at = haystack.indexOf(normal.quote); at !== -1; at = haystack.indexOf(normal.quote, at + 1)) {
    const before = haystack.slice(Math.max(0, at - normal.prefix.length), at);
    const after = haystack.slice(at + normal.quote.length, at + normal.quote.length + normal.suffix.length);
    const score = commonTail(before, normal.prefix) + commonHead(after, normal.suffix);
    if (!best || score > best.score) best = { at, score };
  }
  if (!best) return null;
  return { start: collapsed.toOriginal[best.at]!, end: collapsed.toOriginal[best.at + normal.quote.length - 1]! + 1 };
}

/**
 * The stored anchor for a selection `[start, end)` of `text` (original offsets): the selected text
 * collapsed and trimmed (its first 1000 characters when longer) with up to 64 characters of context
 * on each side. Null when the selection holds no text.
 */
export function buildAnchor(text: string, start: number, end: number): NoteAnchor | null {
  return buildAnchorIn(collapseText(text), start, end);
}

/** buildAnchor over a text collapsed once (collapseText). `start`/`end` are offsets in the original text. */
export function buildAnchorIn(collapsed: CollapsedText, start: number, end: number): NoteAnchor | null {
  const length = collapsed.fromOriginal.length - 1;
  const from = Math.max(0, Math.min(start, end, length));
  const to = Math.min(length, Math.max(start, end, 0));
  let cs = collapsed.fromOriginal[from]!;
  let ce = collapsed.fromOriginal[to]!;
  while (cs < ce && collapsed.text[cs] === " ") cs += 1;
  while (ce > cs && collapsed.text[ce - 1] === " ") ce -= 1;
  if (cs >= ce) return null;
  const quote = headOf(collapsed.text.slice(cs, ce), ANCHOR_QUOTE_MAX).trimEnd();
  ce = cs + quote.length;
  return {
    quote,
    prefix: tailOf(collapsed.text.slice(Math.max(0, cs - ANCHOR_CONTEXT_MAX - 1), cs), ANCHOR_CONTEXT_MAX),
    suffix: headOf(collapsed.text.slice(ce, ce + ANCHOR_CONTEXT_MAX + 1), ANCHOR_CONTEXT_MAX)
  };
}
