import { findMentions, liveTokens, rebaseTokens, storedMentions, textEdit, type MentionToken } from "./mentionTokensModel";

/**
 * The card comment boxes' mentions as whole units (D1733, D1736). Pure. The box shows "@Name" for a
 * stored `@[Name](user:<id>)` and keeps a token for each (Messages' model, used as it is); these
 * helpers add the two rules the card boxes need on top of it:
 *
 * - Opening stored text never loses a mention: a mention that would not be written back exactly as
 *   stored (one glued to a word, `x@[Ada](user:…)`, `@[Ada](user:…)s`, `cc:@[Ada](user:…)`, quoted…)
 *   stays in its stored form in the box, so saving an unedited comment sends back exactly what was stored.
 * - A picked (or opened) mention is one unit: an edit that leaves it no longer standing whole (a
 *   Backspace or Delete into it, a cut over part of it, typing or pasting inside its name or glued to
 *   either end) removes the whole "@Name" and keeps what was typed, so the box never shows a name that
 *   looks linked but is not.
 */

export type Shown = { text: string; tokens: MentionToken[] };

/** The stored text of a box's text and tokens (the same syntax a pick has always written). */
export const storeShown = (text: string, tokens: readonly MentionToken[]) => storedMentions(text, tokens, { channelId: "" });

const nameOf = (label: string) => label.replace(/[\n\r]+/g, " ").trim();

/** Stored text as the box shows it, with only the mentions whose round trip is exact shown as "@Name". */
export function showStored(stored: string): Shown {
  if (!stored.includes("@[")) return { text: stored, tokens: [] };
  const mentions = findMentions(stored);
  const raw = new Set<number>();
  for (let round = 0; round <= mentions.length; round += 1) {
    let text = "";
    let last = 0;
    const tokens: MentionToken[] = [];
    const indexes: number[] = [];
    mentions.forEach((mention, index) => {
      text += stored.slice(last, mention.start);
      last = mention.end;
      const shown = mention.kind === "channel" ? "@channel" : `@${nameOf(mention.label)}`;
      if (raw.has(index) || shown === "@") { raw.add(index); text += stored.slice(mention.start, mention.end); return; }
      tokens.push({ text: shown, kind: mention.kind, id: mention.id, at: text.length });
      indexes.push(index);
      text += shown;
    });
    text += stored.slice(last);
    const live = liveTokens(text, tokens);
    let grew = false;
    tokens.forEach((token, position) => {
      const mention = mentions[indexes[position]!]!;
      const exact = storedMentions(token.text, [{ ...token, at: 0 }], { channelId: token.kind === "channel" ? token.id : "" }) === stored.slice(mention.start, mention.end);
      if (live.get(token.at) !== token || !exact) { raw.add(indexes[position]!); grew = true; }
    });
    if (grew) continue;
    if (storeShown(text, tokens) === stored) return { text, tokens };
    break;
  }
  return { text: stored, tokens: [] };
}

type Range = [number, number];

/**
 * Which tokens stand whole (default: mentionTokensModel's `liveTokens`, the card boxes' rule: a word glued
 * to either end breaks one). Messages passes its own (MSG-F review, D1604: a letter next to a mention
 * keeps it, as Slack does; only an edit into the name breaks it).
 */
export type LiveTokens = (text: string, tokens: readonly MentionToken[]) => Map<number, MentionToken>;

/** A token and whether it stood whole before the edit (only such a token is removed as a unit). */
type Held = { token: MentionToken; wasLive: boolean };

/** `text` without `ranges` (merged where they overlap), with the tokens and the caret moved to match. */
function cut(text: string, held: readonly Held[], ranges: readonly Range[], caret: number) {
  const merged: Range[] = [];
  for (const range of [...ranges].sort((left, right) => left[0] - right[0])) {
    const previous = merged[merged.length - 1];
    if (previous && range[0] <= previous[1]) previous[1] = Math.max(previous[1], range[1]);
    else merged.push([...range]);
  }
  const shift = (at: number) => {
    let moved = at;
    for (const [start, end] of merged) {
      if (end <= at) moved -= end - start;
      else if (start < at) moved -= at - start;
    }
    return moved;
  };
  let out = "";
  let last = 0;
  for (const [start, end] of merged) { out += text.slice(last, start); last = end; }
  out += text.slice(last);
  const inside = (at: number) => merged.some(([start, end]) => at < end && at + 1 > start);
  const kept = held.filter(({ token }) => !inside(token.at))
    .map(({ token, wasLive }) => ({ token: { ...token, at: shift(token.at) }, wasLive }))
    .filter(({ token }) => out.startsWith(token.text, token.at));
  return { text: out, held: kept, caret: shift(caret) };
}

/**
 * Removes `ranges`, then (D1736 again) every mention that stood whole and no longer does once they are
 * gone (a neighbour now glued to what was left), until each token that stood whole still does.
 */
function cutUntilWhole(text: string, held: readonly Held[], ranges: readonly Range[], caret: number, live: LiveTokens = liveTokens): Shown & { caret: number } {
  let state = { text, held: [...held], caret };
  let pending = ranges;
  while (pending.length) {
    state = cut(state.text, state.held, pending, state.caret);
    const standing = live(state.text, state.held.map(({ token }) => token));
    pending = state.held.filter(({ token, wasLive }) => wasLive && standing.get(token.at) !== token).map(({ token }): Range => [token.at, token.at + token.text.length]);
  }
  return { text: state.text, tokens: state.held.map(({ token }) => token), caret: state.caret };
}

/**
 * The box after its text changed from `before` to `after` (caret after the edit when known). A token
 * that stood whole before and no longer does is removed as a unit (what is left of its name goes; the
 * text the edit put in stays). `keepBroken` (an undo or redo of the browser's own history): the edit is
 * taken as it is and such a token only stops being a mention. `caret` is set only when text was removed.
 */
export function settleEdit(before: string, tokens: readonly MentionToken[], after: string, caret: number | null, keepBroken = false, live: LiveTokens = liveTokens): Shown & { caret: number | null } {
  const edit = textEdit(before, after, caret);
  if (!edit) return { text: after, tokens: rebaseTokens(tokens, before, after, caret), caret: null };
  const delta = edit.newEnd - edit.oldEnd;
  const liveBefore = live(before, tokens);
  const held: Held[] = [];
  const ranges: Range[] = [];
  for (const token of tokens) {
    const moved = rebaseTokens([token], before, after, caret)[0];
    const wasLive = liveBefore.get(token.at) === token;
    if (moved && (!wasLive || live(after, [moved]).size)) { held.push({ token: moved, wasLive }); continue; }
    if (!wasLive) continue;
    if (keepBroken) { if (moved) held.push({ token: moved, wasLive: false }); continue; }
    if (moved) { ranges.push([moved.at, moved.at + moved.text.length]); continue; }
    const end = token.at + token.text.length;
    if (token.at < edit.start) ranges.push([token.at, Math.min(end, edit.start)]);
    if (end > edit.oldEnd) ranges.push([Math.max(token.at, edit.oldEnd) + delta, end + delta]);
  }
  if (!ranges.length) return { text: after, tokens: held.map(({ token }) => token), caret: null };
  return cutUntilWhole(after, held, ranges, caret ?? edit.newEnd, live);
}

/**
 * The box's own undo history (D1741): what it showed after each settled change, text and tokens, so an
 * undo or redo of the browser's history (which brings text back, never tokens) gets its mentions back.
 * `at` is the entry the box shows now; `names` is every "@Name" picked or opened in this box, kept when
 * the host replaces the value (the browser may still undo into the text from before).
 */
export type BoxHistory = { entries: Shown[]; at: number; names: ReadonlySet<string> };

/** The most entries a box keeps. */
export const HISTORY_LIMIT = 100;

const withNames = (names: ReadonlySet<string>, tokens: readonly MentionToken[]) => tokens.every((token) => names.has(token.text)) ? names : new Set([...names, ...tokens.map((token) => token.text)]);

/** A fresh history for a box showing `shown` (opened, or replaced by the host), keeping the names seen before. */
export function startHistory(shown: Shown, names: ReadonlySet<string> = new Set()): BoxHistory {
  return { entries: [{ text: shown.text, tokens: [...shown.tokens] }], at: 0, names: withNames(names, shown.tokens) };
}

const sameTokens = (left: readonly MentionToken[], right: readonly MentionToken[]) => left.length === right.length
  && left.every((token, index) => token.at === right[index]!.at && token.text === right[index]!.text && token.id === right[index]!.id && token.kind === right[index]!.kind);

/** The history after a settled change to `shown`: entries after the current one go (as the browser's redo does); at most HISTORY_LIMIT. */
export function recordHistory(history: BoxHistory, shown: Shown): BoxHistory {
  const current = history.entries[history.at];
  if (current && current.text === shown.text && sameTokens(current.tokens, shown.tokens)) return history;
  const entries = [...history.entries.slice(0, history.at + 1), { text: shown.text, tokens: [...shown.tokens] }].slice(-HISTORY_LIMIT);
  return { entries, at: entries.length - 1, names: withNames(history.names, shown.tokens) };
}

/**
 * An undo or redo of the browser's history brought `after` back (caret after it when known). An entry
 * with that exact text gives its tokens back (the nearest one in the direction of travel first). With
 * none, the text is taken as it is, and a whole "@Name" of someone picked in this box that the step put
 * back without its token is removed (D1736: never a name that looks linked but is not); text the step
 * did not touch stays, so a name typed by hand is never removed for this.
 */
export function settleHistory(history: BoxHistory, before: Shown, after: string, caret: number | null, direction: "undo" | "redo", live: LiveTokens = liveTokens): { shown: Shown & { caret: number | null }; history: BoxHistory } {
  const { entries, at } = history;
  const back = Array.from({ length: at }, (_, index) => at - 1 - index);
  const ahead = Array.from({ length: Math.max(0, entries.length - at - 1) }, (_, index) => at + 1 + index);
  for (const index of direction === "undo" ? [...back, ...ahead] : [...ahead, ...back]) {
    const entry = entries[index]!;
    if (entry.text === after) return { shown: { text: after, tokens: [...entry.tokens], caret: null }, history: { ...history, at: index } };
  }
  const kept = settleEdit(before.text, before.tokens, after, caret, true, live);
  const edit = textEdit(before.text, after, caret);
  if (!edit) return { shown: kept, history };
  const touches = (from: number, end: number) => edit.newEnd > edit.start ? from < edit.newEnd && end > edit.start : from <= edit.start && end >= edit.start;
  const standing = live(kept.text, kept.tokens);
  const ranges: Range[] = [];
  for (const name of history.names) {
    for (let from = kept.text.indexOf(name); from >= 0; from = kept.text.indexOf(name, from + 1)) {
      if (standing.has(from) || !touches(from, from + name.length)) continue;
      if (live(kept.text, [{ text: name, kind: "user", id: "", at: from }]).size) ranges.push([from, from + name.length]);
    }
  }
  if (!ranges.length) return { shown: kept, history };
  const held = kept.tokens.map((token) => ({ token, wasLive: standing.get(token.at) === token }));
  const shown = cutUntilWhole(kept.text, held, ranges, caret ?? edit.newEnd, live);
  return { shown, history: recordHistory(history, shown) };
}

/**
 * The span a Backspace (caret right after a whole mention) or Delete (caret right before one) takes as
 * a unit, or null. Only with a collapsed selection.
 */
export function unitAtCaret(text: string, tokens: readonly MentionToken[], start: number, end: number, key: string, live: LiveTokens = liveTokens): Range | null {
  if (start !== end || (key !== "Backspace" && key !== "Delete")) return null;
  for (const token of live(text, tokens).values()) {
    const tokenEnd = token.at + token.text.length;
    if (key === "Backspace" ? tokenEnd === start : token.at === start) return [token.at, tokenEnd];
  }
  return null;
}

/**
 * The selection a box keeps so that no end of it rests inside a whole mention (MSG-F, D1602; for boxes
 * that hold the caret out of a mention rather than letting an edit break it). `previous` is the
 * selection before this change, to tell the way it moved:
 *
 * - a caret inside a mention goes to the edge it was moving towards (→ from before it: its end; ← from
 *   after it: its start), else to the nearer edge (a click; the end on a tie);
 * - an end of a selection inside a mention takes the whole mention in, except when that end just left
 *   the mention's outer edge with the other end fixed (Shift+arrow shrinking the selection), when it
 *   gives the whole mention up.
 *
 * Returns the same pair when nothing rests inside a mention.
 */
export function snapSelection(text: string, tokens: readonly MentionToken[], start: number, end: number, previous: { start: number; end: number } | null = null, live: LiveTokens = liveTokens): [number, number] {
  const standing = [...live(text, tokens).values()];
  const inside = (at: number) => standing.find((token) => at > token.at && at < token.at + token.text.length);
  if (start === end) {
    const token = inside(start);
    if (!token) return [start, end];
    const tokenEnd = token.at + token.text.length;
    const was = previous && previous.start === previous.end ? previous.start : null;
    const to = was !== null && was <= token.at ? tokenEnd : was !== null && was >= tokenEnd ? token.at : start - token.at < tokenEnd - start ? token.at : tokenEnd;
    return [to, to];
  }
  let from = start;
  let to = end;
  const first = inside(start);
  if (first) from = previous && previous.start === first.at && previous.end === end ? first.at + first.text.length : first.at;
  const last = inside(end);
  if (last) to = previous && previous.end === last.at + last.text.length && previous.start === start ? last.at : last.at + last.text.length;
  return from > to ? [to, to] : [from, to];
}

/**
 * Replaces `[start, end)` of a focused textarea with `insert` through the browser's own editing
 * (`document.execCommand("insertText")`, or "delete" for an empty insert), so Ctrl/⌘+Z undoes it as
 * one step; the browser's input event then reaches the box's onChange. False unless the box now holds
 * exactly the expected text: the browser has no such command, refused it, or wrote something else
 * (browsers cut inserted text at `maxlength`, so a mention would be stored cut off). The caller then
 * writes the text itself, as a pick always did: a write from code is not cut at `maxlength`, so a pick
 * that runs past it is written whole and never tried through the browser.
 */
export function editThroughBrowser(element: HTMLTextAreaElement, start: number, end: number, insert: string): boolean {
  const doc = element.ownerDocument as Document & { execCommand?: (command: string, ui?: boolean, value?: string) => boolean };
  if (typeof doc.execCommand !== "function") return false;
  const before = element.value;
  const expected = before.slice(0, start) + insert + before.slice(end);
  if (insert && element.maxLength >= 0 && expected.length > element.maxLength) return false;
  try {
    if (doc.activeElement !== element) element.focus({ preventScroll: true });
    element.setSelectionRange(start, end);
    if (insert) doc.execCommand("insertText", false, insert);
    else doc.execCommand("delete", false);
  } catch { /* the caller writes it */ }
  return element.value === expected && expected !== before;
}
