import { describe, expect, test } from "bun:test";
import { asksChannelMention, channelNoteFor, holdsStoredChannelMention } from "../src/messages/composerModel";
import type { ChannelMentionRule } from "../src/ui/mentions/mentionTokensModel";

/** Messages MSG-I: model rules (D1617). */

const HERE = "0c0c0c0c-0000-4000-8000-000000000001";
const OTHER = "0c0c0c0c-0000-4000-8000-000000000002";
const BIG: ChannelMentionRule = { allowed: true, blocked: null, reach: 35 };
const SMALL: ChannelMentionRule = { allowed: true, blocked: null, reach: 10 };
const BLOCKED: ChannelMentionRule = { allowed: false, blocked: "Only managers can use @channel in conversations over 30 people", reach: 35 };
const stored = (id: string) => `@[channel](channel:${id})`;

describe("a pasted @channel asks too (MSG-I 3, T811)", () => {
  test("the stored syntax for this conversation counts like a typed @channel", () => {
    expect(asksChannelMention(`${stored(HERE)} the build is green`, BIG, HERE)).toBe(true);
    expect(asksChannelMention(`hey ${stored(HERE.toUpperCase())}`, BIG, HERE)).toBe(true);
    // As before: a typed @channel asks.
    expect(asksChannelMention("@channel hi", BIG, HERE)).toBe(true);
  });

  test("only where the server would record it: this conversation's id, outside code", () => {
    expect(asksChannelMention(`${stored(OTHER)} hi`, BIG, HERE)).toBe(false);
    expect(asksChannelMention(`\`${stored(HERE)}\``, BIG, HERE)).toBe(false);
    expect(asksChannelMention(`\`\`\`\n${stored(HERE)}\n\`\`\``, BIG, HERE)).toBe(false);
    expect(asksChannelMention(`[channel](channel:${HERE})`, BIG, HERE)).toBe(false);
    expect(holdsStoredChannelMention(`${stored(HERE)}`, HERE)).toBe(true);
    expect(holdsStoredChannelMention(`${stored(OTHER)}`, HERE)).toBe(false);
  });

  test("below the size or where you may not use it: no question", () => {
    expect(asksChannelMention(stored(HERE), SMALL, HERE)).toBe(false);
    expect(asksChannelMention(stored(HERE), BLOCKED, HERE)).toBe(false);
  });

  test("an edit asks only when it adds one (typed or stored)", () => {
    expect(asksChannelMention(`${stored(HERE)} more`, BIG, HERE, "plain words")).toBe(true);
    expect(asksChannelMention(`${stored(HERE)} more`, BIG, HERE, "@channel plain")).toBe(false);
    expect(asksChannelMention(`${stored(HERE)} more`, BIG, HERE, `${stored(HERE)} plain`)).toBe(false);
    expect(asksChannelMention("@channel more", BIG, HERE, `${stored(HERE)} plain`)).toBe(true);
  });

  test("the note under the box says the same for the stored syntax", () => {
    expect(channelNoteFor(stored(HERE), BIG, HERE)).toBe("@channel will notify the 35 other people here.");
    expect(channelNoteFor(stored(OTHER), BIG, HERE)).toBeNull();
    expect(channelNoteFor(stored(HERE), BLOCKED, HERE)).toBe("@channel won't notify anyone here: only managers can use @channel in conversations over 30 people.");
  });
});
