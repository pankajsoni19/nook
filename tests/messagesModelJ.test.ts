import { describe, expect, test } from "bun:test";
import { asksChannelMention, channelMentionQuestion, forwardNoteAsks, holdsAnyChannelMention, holdsStoredChannelMention, mayHoldStoredChannelMention } from "../src/messages/composerModel";
import { briefFiles, moreFilesText } from "../src/messages/viewsPageModel";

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

  test("review (D1621): an upper-case prefix or id is the same mention, as on the server", () => {
    expect(mayHoldStoredChannelMention(`@[channel](Channel:${ID})`)).toBe(true);
    expect(mayHoldStoredChannelMention("@channel")).toBe(false);
    for (const note of [`@[channel](Channel:${ID})`, `@[channel](CHANNEL:${ID.toUpperCase()})`, `@[Channel](channel:${ID})`]) {
      expect(holdsStoredChannelMention(note, ID)).toBe(true);
      expect(holdsStoredChannelMention(note, ID.toUpperCase())).toBe(true);
      expect(forwardNoteAsks(note, large, ID)).toBe(true);
      expect(asksChannelMention(note, large, ID)).toBe(true);
    }
    expect(holdsStoredChannelMention(`@[channel](CHANNEL:${OTHER})`, ID)).toBe(false);
  });

  test("review (D1621): the question with a count, and without one when the view could not load", () => {
    expect(channelMentionQuestion("#design", 35)).toEqual({ title: "Notify all 35 people in #design?", message: "@channel sends everyone in #design a notification about this message." });
    expect(channelMentionQuestion("#design", null)).toEqual({ title: "Notify everyone in #design?", message: "@channel sends everyone in #design a notification about this message." });
    // With no rule known, a typed or stored @channel for this conversation counts; another id, code, or none does not.
    expect(holdsAnyChannelMention("@channel look", ID)).toBe(true);
    expect(holdsAnyChannelMention(`@[channel](Channel:${ID})`, ID)).toBe(true);
    expect(holdsAnyChannelMention(`@[channel](channel:${OTHER})`, ID)).toBe(false);
    expect(holdsAnyChannelMention("`@channel`", ID)).toBe(false);
    expect(holdsAnyChannelMention("hello", ID)).toBe(false);
  });
});

describe("briefFiles (item B, T815)", () => {
  const live = (name: string, mime: string) => ({ id: name, removed: false, name, mime, size: 1, previewKind: "none" as const, width: null, height: null, url: "u", downloadUrl: "d" });
  const removed = { id: "r", removed: true, name: null, mime: null, size: null, previewKind: null, width: null, height: null, url: null, downloadUrl: null };
  const forward = (names: string[]) => ({ files: names.map((name) => ({ name, notShared: true as const })) }) as never;

  test("none, one, several; removed and not-shared files have no name in the line", () => {
    expect(briefFiles({ files: [], forward: null, deleted: false })).toBeNull();
    expect(briefFiles({ files: [live("a.pdf", "application/pdf")], forward: null, deleted: true })).toBeNull();
    expect(briefFiles({ files: [live("a.pdf", "application/pdf")], forward: null, deleted: false })).toEqual({ kind: "pdf", name: "a.pdf", more: null, count: 1, title: "a.pdf" });
    expect(briefFiles({ files: [live("a.txt", "text/plain"), live("b.png", "image/png"), live("c.zip", "application/zip")], forward: null, deleted: false }))
      .toEqual({ kind: "text", name: "a.txt", more: "+2 more", count: 3, title: "a.txt, b.png, c.zip" });
    expect(briefFiles({ files: [removed, live("b.png", "image/png")], forward: null, deleted: false })).toEqual({ kind: "other", name: "File removed", more: "+1 more", count: 2, title: "File removed, b.png" });
    const hidden = briefFiles({ files: [], forward: forward(["secret.pdf"]), deleted: false })!;
    expect(hidden).toEqual({ kind: "other", name: "File not shared", more: null, count: 1, title: "File not shared" });
    expect(JSON.stringify(hidden)).not.toContain("secret");
  });

  test("review (D1621): the name and the count stay apart, whatever the name holds", () => {
    const long = `${"quarterly-report-final-".repeat(8)}.pdf`;
    const files = [live(long, "application/pdf"), live("b.png", "image/png"), live("c.zip", "application/zip"), live("d.txt", "text/plain")];
    expect(briefFiles({ files, forward: null, deleted: false })).toMatchObject({ name: long, more: "+3 more", count: 4 });
    const bidi = briefFiles({ files: [live("abc‮fdp.exe", "application/pdf"), live("b.png", "image/png")], forward: null, deleted: false })!;
    expect(bidi.name).toBe("abc‮fdp.exe");
    expect(bidi.more).toBe("+1 more");
    expect(moreFilesText(1)).toBeNull();
    expect(moreFilesText(0)).toBeNull();
    expect(moreFilesText(5)).toBe("+4 more");
  });
});

describe("MSG-K chunk boundary (D1623)", () => {
  test("the forward dialog takes the pre-check from shared code, so composerModel stays a chunk of its own", async () => {
    const source = await Bun.file(new URL("../src/messages/ChannelDialogs.tsx", import.meta.url)).text();
    expect(source).not.toContain('from "./composerModel"');
    expect(source).toContain("mayHoldStoredChannelMention");
  });
});
