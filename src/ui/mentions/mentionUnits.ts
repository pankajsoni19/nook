import { findMentions, liveTokens, rebaseTokens, storedMentions, textEdit, type MentionToken } from "../../messages/messageMentionsModel";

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
 * The box after its text changed from `before` to `after` (caret after the edit when known). A token
 * that stood whole before and no longer does is removed as a unit (what is left of its name goes; the
 * text the edit put in stays). `keepBroken` (an undo or redo of the browser's own history): the edit is
 * taken as it is and such a token only stops being a mention. `caret` is set only when text was removed.
 */
export function settleEdit(before: string, tokens: readonly MentionToken[], after: string, caret: number | null, keepBroken = false): Shown & { caret: number | null } {
  const edit = textEdit(before, after, caret);
  if (!edit) return { text: after, tokens: rebaseTokens(tokens, before, after, caret), caret: null };
  const delta = edit.newEnd - edit.oldEnd;
  const liveBefore = liveTokens(before, tokens);
  const kept: MentionToken[] = [];
  const ranges: Range[] = [];
  for (const token of tokens) {
    const moved = rebaseTokens([token], before, after, caret)[0];
    const wasLive = liveBefore.get(token.at) === token;
    if (moved && (!wasLive || liveTokens(after, [moved]).size)) { kept.push(moved); continue; }
    if (!wasLive) continue;
    if (keepBroken) { if (moved) kept.push(moved); continue; }
    if (moved) { ranges.push([moved.at, moved.at + moved.text.length]); continue; }
    const end = token.at + token.text.length;
    if (token.at < edit.start) ranges.push([token.at, Math.min(end, edit.start)]);
    if (end > edit.oldEnd) ranges.push([Math.max(token.at, edit.oldEnd) + delta, end + delta]);
  }
  if (!ranges.length) return { text: after, tokens: kept, caret: null };
  ranges.sort((left, right) => left[0] - right[0]);
  const merged: Range[] = [];
  for (const range of ranges) {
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
  let text = "";
  let last = 0;
  for (const [start, end] of merged) { text += after.slice(last, start); last = end; }
  text += after.slice(last);
  const inside = (at: number) => merged.some(([start, end]) => at < end && at + 1 > start);
  const survivors = kept.filter((token) => !inside(token.at)).map((token) => ({ ...token, at: shift(token.at) })).filter((token) => text.startsWith(token.text, token.at));
  return { text, tokens: survivors, caret: shift(caret ?? edit.newEnd) };
}

/**
 * The span a Backspace (caret right after a whole mention) or Delete (caret right before one) takes as
 * a unit, or null. Only with a collapsed selection.
 */
export function unitAtCaret(text: string, tokens: readonly MentionToken[], start: number, end: number, key: string): Range | null {
  if (start !== end || (key !== "Backspace" && key !== "Delete")) return null;
  for (const token of liveTokens(text, tokens).values()) {
    const tokenEnd = token.at + token.text.length;
    if (key === "Backspace" ? tokenEnd === start : token.at === start) return [token.at, tokenEnd];
  }
  return null;
}

/**
 * Replaces `[start, end)` of a focused textarea with `insert` through the browser's own editing
 * (`document.execCommand("insertText")`, or "delete" for an empty insert), so Ctrl/⌘+Z undoes it as
 * one step; the browser's input event then reaches the box's onChange. False when the browser has no
 * such command or refused it (nothing changed): the caller writes the text itself.
 */
export function editThroughBrowser(element: HTMLTextAreaElement, start: number, end: number, insert: string): boolean {
  const doc = element.ownerDocument as Document & { execCommand?: (command: string, ui?: boolean, value?: string) => boolean };
  if (typeof doc.execCommand !== "function") return false;
  const before = element.value;
  try {
    if (doc.activeElement !== element) element.focus({ preventScroll: true });
    element.setSelectionRange(start, end);
    if (insert) doc.execCommand("insertText", false, insert);
    else doc.execCommand("delete", false);
  } catch { /* the caller writes it */ }
  return element.value !== before;
}
