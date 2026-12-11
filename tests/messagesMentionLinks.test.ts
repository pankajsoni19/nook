import { beforeAll, describe, expect, test } from "bun:test";
import { db, type Session } from "./support/harness";
import { api, bellRows, channelMention, mention, newChannel, person, post, type Json } from "./support/messagesKit";

const { resetMessagePostLimit } = await import("../server/messages/routes");
const { blankLinkText, extractAgentMention, extractMentions, mentionScanText } = await import("../shared/messages");
const { findMentions } = await import("../src/ui/mentions/mentionTokensModel");

/**
 * Messages MSG-I (D1617): a mention written inside a Markdown link's text is not a mention, on the
 * server (`extractMentions`: no record, no notification; `extractAgentMention`: no run) and in the
 * timeline (`findMentions`: no chip). One fixture table drives both sides.
 */

const P = "0190c3d2-7b1e-7000-8000-00000000000a";
const Q = "0190c3d2-7b1e-7000-8000-00000000000b";
const C = "0190c3d2-7b1e-7000-8000-00000000000c";
const A = "0190c3d2-7b1e-7000-8000-00000000000d";
const user = (id: string, name = "Priya") => `@[${name}](user:${id})`;
const agent = (id: string) => `@[Helper](agent:${id})`;

/** [markdown, users recorded, channels recorded, agent, why] */
export const LINK_FIXTURES: Array<[string, string[], string[], string | null, string]> = [
  [`[see ${user(P)}](https://example.test/a)`, [], [], null, "a mention inside a link's text"],
  [`[${user(P)}](https://example.test/a)`, [], [], null, "a link whose whole text is a mention"],
  [`![shot of ${user(P)}](https://example.test/a.png)`, [], [], null, "an image's alt text"],
  [`[ask ${agent(A)} now](https://example.test)`, [], [], null, "an agent inside a link's text starts no run"],
  [`[${channelMention(C)}](https://example.test)`, [], [], null, "@channel inside a link's text"],
  [`${user(P)} and [see ${user(Q, "Quinn")}](https://example.test)`, [P], [], null, "a mention outside the link still counts"],
  [`[docs](https://example.test) ${user(P)}`, [P], [], null, "a mention after a link"],
  [`${user(P)}`, [P], [], null, "a plain mention"],
  [`[note] ${user(P)}`, [P], [], null, "brackets that are not a link"],
  [`[note] (aside) ${user(P)}`, [P], [], null, "a space between ] and ( is no link"],
  [`[unclosed ${user(P)}](https://example.test`, [P], [], null, "no closing parenthesis: not a link"],
  [`\\[escaped ${user(P)}](https://example.test)`, [P], [], null, "an escaped [ opens no link"],
  [`\`[see ${user(P)}](https://e.test)\` ${user(Q, "Quinn")}`, [Q], [], null, "code stays excluded"],
  [`\`\`\`\n${user(P)}\n\`\`\`\n${agent(A)} ${channelMention(C)}`, [], [C], A, "a fenced block stays excluded"],
  [`[outer [inner ${user(P)}](https://i.test)](https://o.test) ${user(Q, "Quinn")}`, [Q], [], null, "nested links: the outer one is blanked"],
  [`@[click ${user(P)}](https://evil.example) ${user(Q, "Quinn")}`, [Q], [], null, "an @ in front of a link does not make it a mention (D1618)"],
  [`@[ask ${agent(A)}](https://evil.example)`, [], [], null, "an @ in front of a link: no agent run (D1618)"],
  [`@[call ${channelMention(C)}](https://evil.example)`, [], [], null, "an @ in front of a link: no @channel (D1618)"],
  [`@[Pri[ya](user:${P}) ${user(Q, "Quinn")}`, [Q], [], null, "a [ inside a mention's label makes no mention (D1618)"]
];

describe("mentions inside a link's text (MSG-I 4, D1617)", () => {
  test("the server and the timeline read the same mentions from every fixture", () => {
    for (const [markdown, users, channels, agentId, why] of LINK_FIXTURES) {
      expect({ why, ...extractMentions(markdown) }).toEqual({ why, userIds: users, channelIds: channels });
      expect({ why, agent: extractAgentMention(markdown) }).toEqual({ why, agent: agentId });
      const found = findMentions(markdown);
      expect({ why, users: found.filter((item) => item.kind === "user").map((item) => item.id) }).toEqual({ why, users });
      expect({ why, channels: found.filter((item) => item.kind === "channel").map((item) => item.id) }).toEqual({ why, channels });
      expect({ why, agent: found.find((item) => item.kind === "agent")?.id ?? null }).toEqual({ why, agent: agentId });
    }
  });

  test("blanking keeps the length and the line breaks; linear on hostile input", () => {
    const text = `[a\n${user(P)}](https://e.test) b`;
    expect(blankLinkText(text)).toHaveLength(text.length);
    expect(blankLinkText(text).split("\n")).toHaveLength(2);
    expect(mentionScanText("no links here")).toBe("no links here");
    const started = performance.now();
    blankLinkText("[".repeat(20_000) + "](".repeat(10_000) + ")".repeat(20_000));
    blankLinkText("[a](b)".repeat(6_000));
    blankLinkText(`[${"[x](y)".repeat(6_000)}](z)`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("the server records nothing for a mention in link text (MSG-I 4)", () => {
  let asha: Session;
  let bo: Session;
  let channel: Json;
  beforeAll(async () => {
    asha = await person("Link Asha");
    bo = await person("Link Bo");
    channel = await newChannel(asha, { kind: "private" });
    await api(asha, "POST", `/messages/channels/${channel.id}/members`, { userIds: [bo.userId] });
  });

  test("no mention row, no bell, no `mentions.users` entry; the same person outside a link is", async () => {
    resetMessagePostLimit();
    const quiet = await post(asha, channel.id, `[see ${mention(bo, "Bo")}](https://example.test/a)`);
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(quiet.message.id)).toEqual([]);
    expect(quiet.message.mentions).toEqual({ users: {}, channel: false, me: false });
    expect(bellRows(bo.userId).filter((row) => row.topic === "messages.mention")).toEqual([]);
    resetMessagePostLimit();
    const loud = await post(asha, channel.id, `${mention(bo, "Bo")} [and the doc](https://example.test/a)`);
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(loud.message.id)).toEqual([{ user_id: bo.userId }]);
    expect(bellRows(bo.userId).filter((row) => row.topic === "messages.mention")).toHaveLength(1);
  });

  test("an edit that moves a mention into a link's text drops its row", async () => {
    resetMessagePostLimit();
    const posted = await post(asha, channel.id, `${mention(bo, "Bo")} please`);
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(posted.message.id)).toHaveLength(1);
    const edited = await api(asha, "PATCH", `/messages/messages/${posted.message.id}`, { markdown: `[${mention(bo, "Bo")} please](https://example.test)` });
    expect(edited.status).toBe(200);
    expect(db.query("SELECT user_id FROM message_mentions WHERE message_id = ?").all(posted.message.id)).toEqual([]);
  });
});
