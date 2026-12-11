import { describe, expect, test } from "bun:test";
import { forwardNoteAsks } from "../src/messages/composerModel";

/** Messages MSG-J (D1620): pure rules. */

const ID = "0c0c0c0c-0000-4000-8000-000000000001";
const OTHER = "0c0c0c0c-0000-4000-8000-000000000002";
const large = { allowed: true, blocked: null, reach: 35 };
const small = { allowed: true, blocked: null, reach: 4 };

describe("forwardNoteAsks (item A)", () => {
  test("only the target's own stored @channel, in a large conversation, asks", () => {
    expect(forwardNoteAsks(`@[channel](channel:${ID}) look`, large, ID)).toBe(true);
    expect(forwardNoteAsks(`@[channel](channel:${ID.toUpperCase()}) look`, large, ID)).toBe(true);
    expect(forwardNoteAsks(`@[channel](channel:${ID}) look`, small, ID)).toBe(false);
    expect(forwardNoteAsks(`@[channel](channel:${ID}) look`, { allowed: false, blocked: null, reach: 35 }, ID)).toBe(false);
    expect(forwardNoteAsks(`@[channel](channel:${OTHER}) look`, large, ID)).toBe(false);
    // A plain "@channel" in the note is text on the server: no question.
    expect(forwardNoteAsks("@channel look", large, ID)).toBe(false);
    // Inside code or a link's text it is not counted either.
    expect(forwardNoteAsks("`@[channel](channel:" + ID + ")`", large, ID)).toBe(false);
    expect(forwardNoteAsks(`[@[channel](channel:${ID})](https://example.test)`, large, ID)).toBe(false);
  });
});
