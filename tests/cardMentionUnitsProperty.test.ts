import { describe, expect, test } from "bun:test";
import { mentionMarkdown } from "../shared/itemActivity";
import { HISTORY_LIMIT, recordHistory, settleEdit, settleHistory, showStored, startHistory, storeShown, unitAtCaret, type BoxHistory, type Shown } from "../src/ui/mentions/mentionUnits";
import { findMentions, liveTokens, textEdit, tokensAfterPick, type MentionToken } from "../src/ui/mentions/mentionTokensModel";

/**
 * D1736 and D1741 over many random cases (seeded, so a failure repeats): opening stored text and saving
 * it unedited gives it back exactly; an edit never leaves a token that is not a whole mention, never puts
 * a picked id on other text, and never shows a picked name that looks linked but is not; and through any
 * run of edits, picks, Backspaces, undos, redos and host resets, every whole picked name the box shows
 * has its token and is stored as that person's mention.
 */

const random = (start: number) => {
  let seed = start;
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
};
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Moves off the low half of a surrogate pair. */
const onBoundary = (text: string, at: number) => { const code = text.charCodeAt(at); return code >= 0xdc00 && code <= 0xdfff ? at - 1 : at; };

describe("showStored and settleEdit over random comments", () => {
  const rnd = random(12345);
  const pickOf = <T,>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!;
  const people: [string, string][] = [
    ["Ada", "00000001-0000-4000-8000-00000000000a"], ["Ada Lovelace", "00000002-0000-4000-8000-00000000000a"], ["Ada", "00000003-0000-4000-8000-00000000000a"],
    ["O]x", "00000001-0000-4000-8000-00000000000b"], ["a)b(", "00000002-0000-4000-8000-00000000000b"], ["[x", "00000003-0000-4000-8000-00000000000b"],
    ["@at", "00000004-0000-4000-8000-00000000000b"], ["😀 Emo", "00000005-0000-4000-8000-00000000000b"], ["שלום", "00000006-0000-4000-8000-00000000000b"],
    ["Ana\nB", "00000007-0000-4000-8000-00000000000b"], ["Lena Fisch", "00000008-0000-4000-8000-00000000000b"]
  ];
  const plain = ["hi", " ", " ", "x", "s", "(", ":", "\"", "**", "`", ", ", "😀", "@", "\n"];
  const inserts = ["(", "*", "**", "\n", "`", "```\n", "", "x", " ", "@", "😀", ")", "]", "ab", "Ada", "@Ada", " @Ada ", "_"];
  const roundTrips: string[] = [];
  const failures: string[] = [];
  for (let round = 0; round < 40000; round += 1) {
    let stored = "";
    for (let count = Math.floor(rnd() * 4); count > 0; count -= 1) {
      for (let n = Math.floor(rnd() * 3); n > 0; n -= 1) stored += pickOf(plain);
      const [name, id] = pickOf(people);
      stored += mentionMarkdown(name, id);
    }
    for (let n = Math.floor(rnd() * 3); n > 0; n -= 1) stored += pickOf(plain);
    const shown = showStored(stored);
    if (storeShown(shown.text, shown.tokens) !== stored) roundTrips.push(JSON.stringify({ stored, shown }));
    if (!shown.tokens.length) continue;
    let start = onBoundary(shown.text, Math.floor(rnd() * (shown.text.length + 1)));
    let end = rnd() < 0.5 ? start : onBoundary(shown.text, Math.min(shown.text.length, start + Math.floor(rnd() * 4)));
    if (end < start) [start, end] = [end, start];
    const insert = pickOf(inserts);
    if (!insert && start === end) continue;
    const after = shown.text.slice(0, start) + insert + shown.text.slice(end);
    const next = settleEdit(shown.text, shown.tokens, after, start + insert.length);
    const live = liveTokens(next.text, next.tokens);
    const problems: string[] = [];
    for (const token of next.tokens) {
      if (live.get(token.at) !== token) problems.push(`a token that is not a whole mention: ${JSON.stringify(token)}`);
      if (!shown.tokens.some((was) => was.id === token.id && was.text === token.text && was.kind === token.kind)) problems.push(`an id on other text: ${JSON.stringify(token)}`);
    }
    const reStored = storeShown(next.text, next.tokens);
    if (findMentions(reStored).length !== findMentions(next.text).length + next.tokens.length) problems.push("a token not stored as its mention");
    // Looks linked but is not: a picked name standing whole without a token, not typed now and not plain text before.
    for (const was of shown.tokens) {
      for (let at = next.text.indexOf(was.text); at >= 0; at = next.text.indexOf(was.text, at + 1)) {
        if (!liveTokens(next.text, [{ ...was, at }]).size || next.tokens.some((token) => token.at === at)) continue;
        if (insert.includes(was.text) || insert.includes(was.text.slice(1))) continue;
        if ([...shown.text.matchAll(new RegExp(escape(was.text), "g"))].some((match) => !shown.tokens.some((token) => token.at === match.index))) continue;
        problems.push(`looks linked: ${JSON.stringify(was.text)} at ${at}`);
      }
    }
    if (problems.length) failures.push(JSON.stringify({ stored, start, end, insert, next, problems }));
  }
  test("an unedited comment saves exactly as stored", () => {
    expect(roundTrips.slice(0, 3)).toEqual([]);
  });
  test("an edit keeps only whole mentions, with their own ids, and no look-alikes", () => {
    expect(failures.slice(0, 3)).toEqual([]);
  });
});

describe("undo and redo over random runs of edits (D1741)", () => {
  // Names typing can never spell (typed text is lower-case, without "@"), so every whole one in the box was picked.
  const people = [{ name: "@Zed", id: "00000001-0000-4000-8000-00000000000c" }, { name: "@Qi Lu", id: "00000002-0000-4000-8000-00000000000c" }];
  const idOf = new Map(people.map((person) => [person.name, person.id]));
  const typed = ["", "x", " ", "ab", "\n", "e", "u", "**", "(", "_"];

  /** The box (what it shows and its history) and the browser's own undo stack, which holds text only. */
  type Run = { shown: Shown; history: BoxHistory; dom: string; undo: string[]; redo: string[]; log: string[] };
  const browserEdit = (run: Run, text: string) => { run.undo.push(run.dom); run.redo = []; run.dom = text; };
  const show = (run: Run, next: Shown) => { run.shown = { text: next.text, tokens: next.tokens }; run.dom = next.text; };

  function step(run: Run, rnd: () => number) {
    const roll = rnd();
    const { text, tokens } = run.shown;
    const at = onBoundary(text, Math.floor(rnd() * (text.length + 1)));
    if (roll < 0.2) {
      // The list opens for an "@" at the start, after a space or "(" only.
      if (at > 0 && !/[\s(]/.test(text[at - 1]!)) return;
      const person = people[Math.floor(rnd() * people.length)]!;
      const insert = text.slice(at).startsWith(" ") ? person.name : `${person.name} `;
      const after = text.slice(0, at) + insert + text.slice(at);
      const next = { text: after, tokens: tokensAfterPick(tokens, text, at, { text: after, token: { text: person.name, kind: "user", id: person.id, at } }) };
      run.log.push(`pick ${person.name} at ${at}`);
      browserEdit(run, after);
      show(run, next);
      run.history = recordHistory(run.history, next);
    } else if (roll < 0.3) {
      const unit = unitAtCaret(text, tokens, at, at, rnd() < 0.5 ? "Backspace" : "Delete");
      if (!unit) return;
      const after = text.slice(0, unit[0]) + text.slice(unit[1]);
      run.log.push(`unit [${unit[0]}, ${unit[1]})`);
      browserEdit(run, after);
      const next = settleEdit(text, tokens, after, unit[0]);
      show(run, next);
      run.history = recordHistory(run.history, next);
    } else if (roll < 0.6) {
      const end = rnd() < 0.6 ? at : onBoundary(text, Math.min(text.length, at + 1 + Math.floor(rnd() * 3)));
      const insert = typed[Math.floor(rnd() * typed.length)]!;
      if (!insert && end === at) return;
      const after = text.slice(0, at) + insert + text.slice(end);
      run.log.push(`replace [${at}, ${end}) with ${JSON.stringify(insert)}`);
      browserEdit(run, after);
      const next = settleEdit(text, tokens, after, at + insert.length);
      show(run, next);
      run.history = recordHistory(run.history, next);
    } else if (roll < 0.97) {
      const direction = roll < 0.8 ? "undo" : "redo";
      const from = direction === "undo" ? run.undo : run.redo;
      const to = direction === "undo" ? run.redo : run.undo;
      const after = from.pop();
      if (after === undefined) return;
      to.push(run.dom);
      run.log.push(`${direction} to ${JSON.stringify(after)}`);
      const edit = textEdit(run.shown.text, after);
      const result = settleHistory(run.history, run.shown, after, edit ? edit.newEnd : null, direction);
      run.history = result.history;
      show(run, result.shown);
    } else {
      // The host replaces the value (posted and cleared); the browser may keep its undo stack.
      run.log.push("host reset");
      run.shown = showStored("");
      run.dom = "";
      run.history = startHistory(run.shown, run.history.names);
    }
  }

  function problems(run: Run): string[] {
    const { text, tokens } = run.shown;
    const live = liveTokens(text, tokens);
    const found: string[] = [];
    for (const person of people) {
      for (let at = text.indexOf(person.name); at >= 0; at = text.indexOf(person.name, at + 1)) {
        if (!liveTokens(text, [{ text: person.name, kind: "user", id: "", at }]).size) continue;
        const token = live.get(at);
        if (!token) found.push(`${person.name} at ${at} looks linked but has no token`);
        else if (token.text !== person.name || token.id !== person.id) found.push(`${person.name} at ${at} has ${JSON.stringify(token)}`);
      }
    }
    for (const token of live.values()) if (idOf.get(token.text) !== token.id) found.push(`a token with another's id: ${JSON.stringify(token)}`);
    const stored = storeShown(text, tokens);
    const mentions = findMentions(stored);
    if (mentions.length !== live.size) found.push(`${live.size} whole mentions shown, ${mentions.length} stored`);
    for (const mention of mentions) if (idOf.get(`@${mention.label}`) !== mention.id) found.push(`stored ${JSON.stringify(mention)}`);
    if (run.history.entries.length > HISTORY_LIMIT) found.push(`${run.history.entries.length} history entries`);
    return found;
  }

  test("every whole picked name shown has its token and is stored as that mention", () => {
    const rnd = random(4242);
    const failures: string[] = [];
    for (let round = 0; round < 1500 && failures.length < 3; round += 1) {
      const shown = showStored("");
      const run: Run = { shown, history: startHistory(shown), dom: "", undo: [], redo: [], log: [] };
      const steps = 10 + Math.floor(rnd() * 60);
      for (let index = 0; index < steps; index += 1) {
        step(run, rnd);
        const found = problems(run);
        if (found.length) { failures.push(JSON.stringify({ round, log: run.log, shown: run.shown, found })); break; }
      }
    }
    expect(failures).toEqual([]);
  });

  test("an undo back to a picked text gets the mention back; one with no matching entry drops the look-alike", () => {
    let history = startHistory({ text: "", tokens: [] });
    const zed: MentionToken = { text: "@Zed", kind: "user", id: people[0]!.id, at: 3 };
    history = recordHistory(history, { text: "Hi @z", tokens: [] });
    history = recordHistory(history, { text: "Hi @Zed ", tokens: [zed] });
    history = recordHistory(history, { text: "Hi ", tokens: [] });
    // Undo of the Backspace that took "@Zed": the entry with the token.
    const undo = settleHistory(history, { text: "Hi ", tokens: [] }, "Hi @Zed ", 8, "undo");
    expect(undo.shown).toEqual({ text: "Hi @Zed ", tokens: [zed], caret: null });
    expect(undo.history.at).toBe(2);
    // Redo: the nearest entry ahead with that text ("Hi " is also earlier text in a longer run).
    const redo = settleHistory(undo.history, undo.shown, "Hi ", 3, "redo");
    expect(redo.history.at).toBe(3);
    // After the host cleared the box, the browser's undo brings text the box no longer has an entry for.
    const fresh = startHistory({ text: "", tokens: [] }, history.names);
    const stale = settleHistory(fresh, { text: "", tokens: [] }, "Hi @Zed and @Ann ", 17, "undo");
    expect(stale.shown.text).toBe("Hi  and @Ann ");
    expect(stale.shown.tokens).toEqual([]);
    // A name typed by hand outside the step stays as it is.
    const kept = settleHistory(fresh, { text: "@Zed typed", tokens: [] }, "@Zed typed!", 11, "redo");
    expect(kept.shown.text).toBe("@Zed typed!");
  });

  test("the history keeps at most HISTORY_LIMIT entries and drops what lies ahead on a new edit", () => {
    let history = startHistory({ text: "", tokens: [] });
    for (let index = 1; index <= HISTORY_LIMIT + 20; index += 1) history = recordHistory(history, { text: "x".repeat(index), tokens: [] });
    expect(history.entries.length).toBe(HISTORY_LIMIT);
    expect(history.entries.at(-1)!.text).toBe("x".repeat(HISTORY_LIMIT + 20));
    history = { ...history, at: 10 };
    history = recordHistory(history, { text: "new", tokens: [] });
    expect(history.entries.length).toBe(12);
    expect(history.at).toBe(11);
  });
});
