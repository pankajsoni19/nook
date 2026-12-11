import { describe, expect, test } from "bun:test";
import { asksChannelMention, channelNoteFor, holdsStoredChannelMention } from "../src/messages/composerModel";
import type { ChannelMentionRule } from "../src/ui/mentions/mentionTokensModel";
import { formatMessagesPath, malformedThreadId, messagesRoute, parseMessagesSegments, phonePane, routeSegments } from "../src/messages/routeModel";

describe("a junk thread segment (MSG-I 5, D1617)", () => {
  const SEG = "general-3qovxl65ot";
  const UUID = "01a25a77-e2e6-76de-b14a-0ee1e776b0b6";
  test("a malformed thread id keeps its address and is a thread route the pane marks malformed", () => {
    for (const junk of ["not-an-id", "123", "01a25a77", "Zz_top"]) {
      const path = parseMessagesSegments([SEG, "t", junk]);
      expect(path).toEqual([SEG, "t", junk]);
      const route = messagesRoute(path);
      expect(route).toMatchObject({ view: "channel", segment: SEG, threadId: junk, messageId: null });
      expect(phonePane(route)).toBe("thread");
      expect(formatMessagesPath(routeSegments(route))).toBe(`/messages/${SEG}/t/${junk}`);
      expect(malformedThreadId(junk)).toBe(true);
    }
    expect(malformedThreadId(UUID)).toBe(false);
    expect(malformedThreadId(null)).toBe(false);
  });

  test("other shapes keep the module's convention: the channel alone (the address is rewritten to it)", () => {
    expect(parseMessagesSegments([SEG, "junk"])).toEqual([SEG]);
    expect(parseMessagesSegments([SEG, "t"])).toEqual([SEG]);
    expect(parseMessagesSegments([SEG, "t", "x", "y"])).toEqual([SEG]);
    expect(parseMessagesSegments([SEG, "m", "junk"])).toEqual([SEG]);
    expect(parseMessagesSegments([SEG, "t", UUID.toUpperCase()])).toEqual([SEG, "t", UUID]);
  });
});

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
    // D1618: an @channel inside a link's text notifies nobody, so it asks nothing and shows no note.
    expect(asksChannelMention("[@channel](https://example.test) hi", BIG, HERE)).toBe(false);
    expect(channelNoteFor("see [@channel](https://example.test)", BIG, HERE)).toBeNull();
    expect(asksChannelMention("[@channel](https://example.test) @channel", BIG, HERE)).toBe(true);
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
