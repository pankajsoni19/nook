import { describe, expect, test } from "bun:test";
import { snapSelection, settleEdit, settleHistory, recordHistory, startHistory, unitAtCaret } from "../src/ui/mentions/mentionUnits";
import type { MentionToken } from "../src/ui/mentions/mentionTokensModel";

/**
 * MSG-F (D1602): Messages' boxes hold a mention as one unit through the shared mentionUnits module.
 * `snapSelection` is the one addition (the caret never rests inside a mention; a selection takes whole
 * ones); the rest is the card boxes' model as it is, checked here on Messages' kinds of token.
 */

const PRIYA = "00000000-0000-4000-8000-00000000000a";
const AGENT = "00000000-0000-4000-8000-0000000000a9";
const text = "Hi @Priya Patel and @Team Helper ok";
const tokens: MentionToken[] = [
  { text: "@Priya Patel", kind: "user", id: PRIYA, at: 3 },
  { text: "@Team Helper", kind: "agent", id: AGENT, at: 20 }
];
const priyaEnd = 3 + "@Priya Patel".length; // 15
const agentEnd = 20 + "@Team Helper".length; // 32

describe("snapSelection: a caret never rests inside a mention", () => {
  test("outside a mention, or at its edges, nothing moves", () => {
    for (const at of [0, 3, priyaEnd, 17, 20, agentEnd, text.length]) expect(snapSelection(text, tokens, at, at, null)).toEqual([at, at]);
    expect(snapSelection(text, tokens, 0, 2, null)).toEqual([0, 2]);
    expect(snapSelection(text, [], 6, 6, null)).toEqual([6, 6]);
  });

  test("→ from the mention's start goes to its end; ← from its end goes to its start", () => {
    expect(snapSelection(text, tokens, 4, 4, { start: 3, end: 3 })).toEqual([priyaEnd, priyaEnd]);
    expect(snapSelection(text, tokens, priyaEnd - 1, priyaEnd - 1, { start: priyaEnd, end: priyaEnd })).toEqual([3, 3]);
    // ↑/↓ from far away: still the way it moved.
    expect(snapSelection(text, tokens, 25, 25, { start: 0, end: 0 })).toEqual([agentEnd, agentEnd]);
    expect(snapSelection(text, tokens, 25, 25, { start: text.length, end: text.length })).toEqual([20, 20]);
  });

  test("a click (no previous caret, or a selection before) goes to the nearer edge, the end on a tie", () => {
    expect(snapSelection(text, tokens, 5, 5, null)).toEqual([3, 3]);
    expect(snapSelection(text, tokens, 13, 13, null)).toEqual([priyaEnd, priyaEnd]);
    expect(snapSelection(text, tokens, 9, 9, { start: 0, end: 2 })).toEqual([priyaEnd, priyaEnd]);
  });

  test("a selection takes whole mentions; Shift+arrow back out of one gives it up", () => {
    // A double click on "Patel".
    expect(snapSelection(text, tokens, 10, priyaEnd, null)).toEqual([3, priyaEnd]);
    // Dragging from inside one name to inside the other.
    expect(snapSelection(text, tokens, 6, 24, null)).toEqual([3, agentEnd]);
    // Shift+→ from the start of a mention.
    expect(snapSelection(text, tokens, 3, 4, { start: 3, end: 3 })).toEqual([3, priyaEnd]);
    // Shift+← back from its end: the mention is given up.
    expect(snapSelection(text, tokens, 3, priyaEnd - 1, { start: 3, end: priyaEnd })).toEqual([3, 3]);
    // Shift+← from after a mention.
    expect(snapSelection(text, tokens, priyaEnd - 1, priyaEnd, { start: priyaEnd, end: priyaEnd })).toEqual([3, priyaEnd]);
    // The start shrinking forward out of one (the other end fixed).
    expect(snapSelection(text, tokens, 4, 30, { start: 3, end: 30 })[0]).toBe(priyaEnd);
  });

  test("a mention that no longer stands whole is ordinary text", () => {
    const glued = "Hi @Priya Patelx";
    expect(snapSelection(glued, [tokens[0]!], 6, 6, null)).toEqual([6, 6]);
  });
});

describe("the shared rules on Messages' tokens (D1736, D1741 reused)", () => {
  test("Backspace after a whole mention, Delete before one, take it whole", () => {
    expect(unitAtCaret(text, tokens, priyaEnd, priyaEnd, "Backspace")).toEqual([3, priyaEnd]);
    expect(unitAtCaret(text, tokens, 20, 20, "Delete")).toEqual([20, agentEnd]);
    expect(unitAtCaret(text, tokens, 16, 16, "Backspace")).toBeNull();
  });

  test("an edit that breaks a mention (a word deletion) removes the rest of it; typing stays", () => {
    // Ctrl+Backspace took "Patel" only.
    const after = "Hi @Priya  and @Team Helper ok";
    const settled = settleEdit(text, tokens, after, 10);
    expect(settled.text).toBe("Hi  and @Team Helper ok");
    expect(settled.tokens).toEqual([{ ...tokens[1]!, at: 8 }]);
    expect(settled.caret).toBe(3);
    // A letter typed inside the agent's name: the name goes, the letter stays.
    const typed = settleEdit(text, tokens, "Hi @Priya Patel and @Team xHelper ok", 27);
    expect(typed.text).toBe("Hi @Priya Patel and x ok");
    expect(typed.tokens).toEqual([tokens[0]!]);
  });

  test("undo brings a mention back with its kind and id; redo takes it away again", () => {
    let history = startHistory({ text, tokens });
    const removed = settleEdit(text, tokens, "Hi  and @Team Helper ok", 3);
    history = recordHistory(history, removed);
    const undo = settleHistory(history, removed, text, priyaEnd, "undo");
    expect(undo.shown.text).toBe(text);
    expect(undo.shown.tokens).toEqual(tokens);
    const redo = settleHistory(undo.history, undo.shown, removed.text, 3, "redo");
    expect(redo.shown.tokens).toEqual(removed.tokens);
  });
});
