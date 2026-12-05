import { describe, expect, test } from "bun:test";
import { BLOCK_LIMITS, blocksToText, parseMessageBlocks, type MessageBlock } from "../shared/messageBlocks";
import { channelNameProblem, messagePath, messagesPath, normalizeChannelName, threadPath } from "../shared/messages";

/** `nook.blocks/v1` (docs/plan/MESSAGES.md §5.5, D1504, T764, T770) and the shared Messages helpers. */

const every: MessageBlock[] = [
  { type: "header", text: "Deploy finished" },
  { type: "status", tone: "success", label: "Passed" },
  { type: "section", text: "Build **4512** went out.", fields: [{ label: "Env", value: "prod" }, { label: "Took", value: "3 min" }] },
  { type: "divider" },
  { type: "context", elements: ["CI", "2 min ago"] },
  { type: "table", columns: ["Check", "Result", "Ms"], rows: [["lint", "ok", 120], ["tests", "ok", null], ["flaky", false, 3.5]] },
  { type: "code", text: "bun test", language: "sh" },
  { type: "list", style: "number", items: ["Pull", "Build"] },
  { type: "list", items: ["One"] }
];

describe("nook.blocks/v1", () => {
  test("accepts each block type", () => {
    const parsed = parseMessageBlocks(every);
    expect(parsed.ok).toBe(true);
    for (const block of every) expect(parseMessageBlocks([block]).ok).toBe(true);
  });

  test("refuses unknown types and keys with the path of the problem", () => {
    const unknownType = parseMessageBlocks([{ type: "header", text: "ok" }, { type: "image", url: "https://example.com/x.png" }]);
    expect(unknownType.ok).toBe(false);
    expect(!unknownType.ok && unknownType.issues[0]).toMatch(/^1/);
    const unknownKey = parseMessageBlocks([{ type: "header", text: "Hi", onclick: "x" }]);
    expect(!unknownKey.ok && unknownKey.issues.join(" ")).toMatch(/^0/);
    expect(!unknownKey.ok && unknownKey.issues.join(" ")).toContain("onclick");
    const nestedKey = parseMessageBlocks([{ type: "section", fields: [{ label: "a", value: "b", href: "javascript:x" }] }]);
    expect(nestedKey.ok).toBe(false);
    expect(parseMessageBlocks([{ type: "section" }]).ok).toBe(false);
    expect(parseMessageBlocks([{ type: "status", tone: "purple", label: "x" }]).ok).toBe(false);
    expect(parseMessageBlocks("not a list").ok).toBe(false);
    const ragged = parseMessageBlocks([{ type: "table", columns: ["a", "b"], rows: [["1"]] }]);
    expect(!ragged.ok && ragged.issues[0]).toContain("0.rows");
  });

  test("enforces the caps: 50 blocks, 64 KiB, table 20 × 100, 10 fields", () => {
    expect(parseMessageBlocks(Array.from({ length: BLOCK_LIMITS.blocks }, () => ({ type: "divider" }))).ok).toBe(true);
    expect(parseMessageBlocks(Array.from({ length: BLOCK_LIMITS.blocks + 1 }, () => ({ type: "divider" }))).ok).toBe(false);
    const big = Array.from({ length: 30 }, () => ({ type: "section", text: "x".repeat(2_500) }));
    const oversize = parseMessageBlocks(big);
    expect(!oversize.ok && oversize.issues.join(" ")).toContain("65536");
    expect(parseMessageBlocks([{ type: "table", columns: Array.from({ length: 21 }, (_, i) => `c${i}`), rows: [] }]).ok).toBe(false);
    expect(parseMessageBlocks([{ type: "table", columns: ["a"], rows: Array.from({ length: 101 }, () => ["x"]) }]).ok).toBe(false);
    expect(parseMessageBlocks([{ type: "table", columns: ["a"], rows: Array.from({ length: 100 }, () => ["x"]) }]).ok).toBe(true);
    expect(parseMessageBlocks([{ type: "section", fields: Array.from({ length: 11 }, () => ({ label: "a", value: "b" })) }]).ok).toBe(false);
  });

  test("projects to plain text", () => {
    expect(blocksToText(every)).toBe([
      "Deploy finished", "[Passed]", "Build **4512** went out.\nEnv: prod\nTook: 3 min", "CI · 2 min ago",
      "Check\tResult\tMs\nlint\tok\t120\ntests\tok\t\nflaky\tfalse\t3.5", "bun test", "1. Pull\n2. Build", "- One"
    ].join("\n\n"));
    expect(blocksToText([])).toBe("");
  });
});

describe("shared helpers", () => {
  test("channel names and paths", () => {
    expect(normalizeChannelName("  #Team Updates.Q4!")).toBe("team-updates-q4");
    expect(channelNameProblem("ok_name-1")).toBeNull();
    expect(channelNameProblem("Bad")).not.toBeNull();
    expect(channelNameProblem("x".repeat(81))).not.toBeNull();
    expect(messagesPath("general", "0abcdefghi")).toBe("/messages/general-0abcdefghi");
    expect(threadPath("general", "0abcdefghi", "m1")).toBe("/messages/general-0abcdefghi/t/m1");
    expect(messagePath(null, "0abcdefghi", "m1")).toBe("/messages/untitled-0abcdefghi/m/m1");
  });
});
