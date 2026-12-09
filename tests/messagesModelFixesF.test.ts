import { describe, expect, test } from "bun:test";
import { findMentions, type MentionToken } from "../src/ui/mentions/mentionTokensModel";
import { settleEdit, snapSelection, unitAtCaret } from "../src/ui/mentions/mentionUnits";
import { standingTokens, storedStanding } from "../src/messages/composerModel";

/**
 * The UX review of MSG-F, fixed (D1604): in Messages' boxes a mention stands while its "@Name" is still
 * where it was picked, whatever is typed next to it (Slack); only an edit into the name breaks it.
 */

const PRIYA = "00000000-0000-4000-8000-00000000000a";
const AGENT = "00000000-0000-4000-8000-0000000000a9";
const CHANNEL = "01a2451e-53d2-751e-b208-1302a86d00e5";
const priya = (at: number): MentionToken => ({ text: "@Priya Patel", kind: "user", id: PRIYA, at });
const stored = (text: string, tokens: MentionToken[]) => storedStanding(text, tokens, { channelId: CHANNEL });

describe("standingTokens", () => {
  test("a mention glued to a word on either side still stands; one cut into, or inside code, does not", () => {
    expect([...standingTokens("Hi@Priya Patel there", [priya(2)]).keys()]).toEqual([2]);
    expect([...standingTokens("Hi @Priya Patelx", [priya(3)]).keys()]).toEqual([3]);
    expect(standingTokens("Hi @Priya Pxatel", [priya(3)]).size).toBe(0);
    expect(standingTokens("Hi `@Priya Patel`", [priya(4)]).size).toBe(0);
    expect(standingTokens("anything", []).size).toBe(0);
  });
});

describe("storedStanding: what is sent", () => {
  test("a letter right after a mention: the mention, then the letter (the server and the chips read it so)", () => {
    const out = stored("Hi @Priya Patelx", [priya(3)]);
    expect(out).toBe(`Hi @[Priya Patel](user:${PRIYA})x`);
    expect(findMentions(out).map((found) => found.id)).toEqual([PRIYA]);
  });
  test("glued before, an agent glued after, and an ordinary one: all stored, positions kept", () => {
    const agent: MentionToken = { text: "@Team Helper", kind: "agent", id: AGENT, at: 22 };
    const text = "Hi@Priya Patel, ask x@Team Helper now";
    const tokens = [priya(2), { ...agent, at: 21 }];
    expect(stored(text, tokens)).toBe(`Hi@[Priya Patel](user:${PRIYA}), ask x@[Team Helper](agent:${AGENT}) now`);
    expect(stored("cc @Priya Patel and Hi@Priya Patel", [priya(3), priya(22)])).toBe(`cc @[Priya Patel](user:${PRIYA}) and Hi@[Priya Patel](user:${PRIYA})`);
  });
  test("a channel token glued to text", () => {
    expect(stored("ping@channel", [{ text: "@channel", kind: "channel", id: CHANNEL, at: 4 }])).toBe(`ping@[channel](channel:${CHANNEL})`);
  });
});

describe("the mention unit with Messages' rule", () => {
  test("H2: Backspace with the caret at a mention's left edge removes the space only", () => {
    const next = settleEdit("Hi @Priya Patel there", [priya(3)], "Hi@Priya Patel there", 2, false, standingTokens);
    expect(next).toEqual({ text: "Hi@Priya Patel there", tokens: [priya(2)], caret: null });
  });
  test("M1: a letter typed at either edge keeps the mention", () => {
    expect(settleEdit("Hi @Priya Patel", [priya(3)], "Hi @Priya Patelx", 16, false, standingTokens).tokens).toEqual([priya(3)]);
    expect(settleEdit("Hi @Priya Patel", [priya(3)], "Hi x@Priya Patel", 4, false, standingTokens).tokens).toEqual([priya(4)]);
  });
  test("an edit into the name still removes it whole, what was typed stays", () => {
    expect(settleEdit("Hi @Priya Patel ok", [priya(3)], "Hi @Priya Pxatel ok", 12, false, standingTokens)).toEqual({ text: "Hi x ok", tokens: [], caret: 4 });
  });
  test("Backspace after a glued mention takes it whole; the caret never rests inside it", () => {
    expect(unitAtCaret("Hi@Priya Patelx", [priya(2)], 14, 14, "Backspace", standingTokens)).toEqual([2, 14]);
    expect(snapSelection("Hi @Priya Patelx", [priya(3)], 12, 12, null, standingTokens)).toEqual([15, 15]);
  });
});
