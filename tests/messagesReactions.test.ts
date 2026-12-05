import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { db, type Session } from "./support/harness";
import { api, newChannel, person, post, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { resetReactionRateLimit, setReaction, ReactionError } = await import("../server/reactions/service");
const { reactionTarget, reactionTargetKinds } = await import("../server/reactions/targets");
const { fullSetKey, isFullSetKey } = await import("../server/reactions/emojiSet");
const { CURATED_SHORTCODES, REACTIONS } = await import("../shared/reactions");
const { buildEmojiCatalog, formatServerShortcodes } = await import("../scripts/buildEmojiCatalog");
const { loadEmojiCatalog } = await import("../src/ui/emojiData");
const { rankShortcodes, searchEmoji } = await import("../src/ui/emojiModel");

/**
 * Messages MSG-B: any emoji as a message reaction (docs/plan/MESSAGES.md §7.7, D1542, T777) and the
 * Slack-style aliases. `message` takes the full catalog (canonical names stored; the curated 12 keep
 * their keys), at most 20 different emoji per message; every other target stays on the curated 12.
 * The server's shortcode copy matches the client catalog; aliases add names without changing any.
 */

let owner: Session;
let member: Session;
let channel: Json;
const root = join(import.meta.dir, "..");
const catalogFile = JSON.parse(readFileSync(join(root, "src", "ui", "emojiCatalog.json"), "utf8")) as { cap: number; categories: Record<string, Array<[string, string, string, string, 0 | 1]>> };
const serverFile = readFileSync(join(root, "server", "reactions", "emojiShortcodes.json"), "utf8");

const react = (session: Session, messageId: string, key: string, on = true) => api(session, on ? "PUT" : "DELETE", `/reactions/message/${messageId}/${encodeURIComponent(key)}`);

beforeAll(async () => {
  owner = await person("React Owner");
  member = await person("React Member");
  channel = await newChannel(owner);
  await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [member.userId] });
});
beforeEach(() => { resetReactionRateLimit(); resetMessagePostLimit(); });

describe("T777 the full set on messages", () => {
  test("any catalog name works and is stored by its canonical name; the curated 12 keep their keys", async () => {
    const { message } = await post(owner, channel.id, "react to me");
    const sparkles = await react(member, message.id, "sparkles");
    expect(sparkles.status).toBe(200);
    expect(sparkles.body.reactions).toEqual([{ emoji: "sparkles", count: 1, reacted: true, names: [], more: 0 }]);
    // Aliases: thumbsup and +1 are 👍, stored as the curated key so old and new reactions are one chip.
    await react(owner, message.id, "thumbsup");
    const plusOne = await react(member, message.id, "+1");
    expect(plusOne.body.reactions.find((item: Json) => item.emoji === "thumbs_up")).toMatchObject({ count: 2 });
    // A Slack-only alias and a name with digits.
    expect((await react(member, message.id, "thinking_face")).body.reactions.some((item: Json) => item.emoji === "thinking")).toBe(true);
    expect((await react(member, message.id, "100")).body.reactions.some((item: Json) => item.emoji === "100")).toBe(true);
    // Removal by any of its names.
    expect((await react(member, message.id, "thumbsup", false)).body.reactions.find((item: Json) => item.emoji === "thumbs_up")).toMatchObject({ count: 1, reacted: false });
    const view = (await api(owner, "GET", `/messages/messages/${message.id}`)).body.message as Json;
    // Chips keep first-reaction order; two in one millisecond tie by key, so compare as a set here.
    expect(view.reactions.map((item: Json) => item.emoji).sort()).toEqual(["100", "sparkles", "thinking", "thumbs_up"]);
    expect(db.query("SELECT emoji FROM reactions WHERE target_kind = 'message' AND target_id = ? ORDER BY emoji").all(message.id).map((row) => (row as { emoji: string }).emoji))
      .toEqual(["100", "sparkles", "thinking", "thumbs_up"]);
  });

  test("unknown or malformed keys are refused", async () => {
    const { message } = await post(owner, channel.id, "bad keys");
    for (const key of ["notanemoji_zz", "SPARKLES", "a b", "👍", "x".repeat(65), "drop table"]) {
      const result = await react(member, message.id, key);
      expect({ key, status: result.status, code: result.body.code }).toEqual({ key, status: 400, code: "INVALID_EMOJI" });
    }
  });

  test("at most 20 different emoji per message (409); more of an existing one is fine", async () => {
    const { message } = await post(owner, channel.id, "crowded");
    const names = Object.values(catalogFile.categories).flat().slice(0, 25).map((row) => row[2].split(" ")[0]!).filter(Boolean);
    for (const name of names.slice(0, 20)) expect((await react(owner, message.id, name)).status).toBe(200);
    resetReactionRateLimit();
    const over = await react(owner, message.id, names[20]!);
    expect(over.status).toBe(409);
    expect(over.body.code).toBe("TOO_MANY_REACTIONS");
    expect((await react(member, message.id, names[0]!)).status).toBe(200);
    expect((db.query("SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE target_id = ?").get(message.id) as { n: number }).n).toBe(20);
  });

  test("viewers and guests who are members react; outsiders get 404", async () => {
    const viewer = await person("React viewer", "viewer");
    const outsider = await person("React outsider");
    await api(owner, "POST", `/messages/channels/${channel.id}/members`, { userIds: [viewer.userId] });
    const { message } = await post(owner, channel.id, "for viewers");
    expect((await react(viewer, message.id, "wave")).status).toBe(200);
    const privateRoom = await newChannel(owner, { kind: "private" });
    const hidden = await post(owner, privateRoom.id, "private");
    expect((await react(outsider, hidden.message.id, "wave")).status).toBe(404);
  });
});

describe("every other target stays curated", () => {
  test("only message is full; a catalog name is refused elsewhere before anything else is looked at", async () => {
    const kinds = reactionTargetKinds();
    expect(kinds).toEqual(expect.arrayContaining(["card_comment", "message"]));
    for (const kind of kinds) {
      const target = reactionTarget(kind)!;
      expect({ kind, set: target.emojiSet ?? "curated" }).toEqual({ kind, set: kind === "message" ? "full" : "curated" });
      if (kind === "message") continue;
      for (const key of ["+1", "sparkles", "thumbsup", "100"]) {
        const refused = await setReaction(owner.userId, kind, crypto.randomUUID(), key, true).then(() => null, (error: unknown) => error);
        expect(refused).toBeInstanceOf(ReactionError);
        expect({ kind, key, status: (refused as InstanceType<typeof ReactionError>).status, code: (refused as InstanceType<typeof ReactionError>).code }).toEqual({ kind, key, status: 400, code: "INVALID_EMOJI" });
      }
      // A curated key passes the key check (the made-up target is then simply not found).
      const curated = await setReaction(owner.userId, kind, crypto.randomUUID(), "thumbs_up", true).then(() => null, (error: unknown) => error);
      expect((curated as InstanceType<typeof ReactionError>).status).toBe(404);
    }
  });

  test("the card comment routes still refuse a catalog name", async () => {
    const result = await api(owner, "PUT", `/tasks/comments/${crypto.randomUUID()}/reactions/sparkles`);
    expect(result.status).toBe(400);
    expect(result.body.code).toBe("INVALID_EMOJI");
  });
});

describe("the catalog, the server copy, and the aliases", () => {
  test("the server's shortcode file is generated from the same catalog (in sync)", () => {
    expect(formatServerShortcodes(catalogFile)).toBe(serverFile);
  });

  test("the curated keys map to the catalog emoji with the same glyph", () => {
    const byCode = new Map(Object.values(catalogFile.categories).flat().flatMap((row) => row[2].split(" ").filter(Boolean).map((code) => [code, row] as const)));
    for (const reaction of REACTIONS) {
      const row = byCode.get(CURATED_SHORTCODES[reaction.key])!;
      expect({ key: reaction.key, glyph: row[0].replace(/️/g, ""), canonical: row[2].split(" ")[0] }).toEqual({ key: reaction.key, glyph: reaction.glyph.replace(/️/g, ""), canonical: CURATED_SHORTCODES[reaction.key] });
      expect(fullSetKey(CURATED_SHORTCODES[reaction.key])).toBe(reaction.key);
    }
    expect(isFullSetKey("thumbsup")).toBe(false);
    expect(isFullSetKey("sparkles")).toBe(true);
    expect(fullSetKey("nope_nope")).toBeNull();
  });

  test("Slack names are extra names: no canonical name changes and no name moves to another emoji", () => {
    const data = [
      { label: "thumbs up", hexcode: "1F44D", emoji: "👍", group: 1, order: 1, version: 0.6 },
      { label: "thinking face", hexcode: "1F914", emoji: "🤔", group: 0, order: 2, version: 1 },
      { label: "squid", hexcode: "1F991", emoji: "🦑", group: 3, order: 3, version: 3 }
    ];
    const github = { "1F44D": ["+1", "thumbsup"], "1F914": "thinking" };
    const emojibase = { "1F991": "squid" };
    const slack = { "1F44D": ["+1", "thumbsup"], "1F914": "thinking_face", "1F991": ["squid", "thinking"] };
    const rows = Object.values(buildEmojiCatalog(data, github, emojibase, slack).categories).flat();
    expect(rows.map((row) => [row[0], row[2]])).toEqual([["🤔", "thinking thinking_face"], ["👍", "+1 thumbsup"], ["🦑", "squid"]]);
    // Without the Slack preset the result is what it was before D1542.
    expect(Object.values(buildEmojiCatalog(data, github, emojibase).categories).flat().map((row) => row[2])).toEqual(["thinking", "+1 thumbsup", "squid"]);
  });

  test("the most used Slack names resolve", async () => {
    const catalog = await loadEmojiCatalog();
    for (const name of ["thumbsup", "+1", "thumbsdown", "-1", "tada", "pray", "joy", "heart", "fire", "100", "eyes", "white_check_mark", "x", "rocket", "raised_hands", "wave", "clap", "thinking_face", "slightly_smiling_face"]) {
      expect({ name, found: catalog.byShortcode.has(name) }).toEqual({ name, found: true });
      expect({ name, server: fullSetKey(name) !== null }).toEqual({ name, server: true });
    }
  });

  test("ranking: exact and prefix matches come before fuzzy ones, in the list and in the picker", async () => {
    const catalog = await loadEmojiCatalog();
    expect(rankShortcodes("thu", catalog)[0]!.emoji.glyph).toBe("👍");
    expect(rankShortcodes("thinking_f", catalog)[0]!.emoji.glyph).toBe("🤔");
    const ranked = rankShortcodes("pra", catalog, 20);
    const firstFuzzy = ranked.findIndex((match) => !match.shortcode.startsWith("pra"));
    expect(ranked.slice(0, firstFuzzy).every((match) => match.shortcode.startsWith("pra"))).toBe(true);
    expect(ranked.slice(firstFuzzy).every((match) => !match.shortcode.startsWith("pra"))).toBe(true);
    expect(ranked[0]!.emoji.glyph).toBe("🙏");
    // The picker: 🙏 (shortcode "pray") before 📿 (named "prayer beads").
    expect(searchEmoji("pra", catalog)[0]!.glyph).toBe("🙏");
    expect(searchEmoji("thu", catalog)[0]!.glyph).toBe("👍");
    expect(searchEmoji("+1", catalog)[0]!.glyph).toBe("👍");
    expect(searchEmoji("tada", catalog)[0]!.glyph).toBe("🎉");
  });
});
