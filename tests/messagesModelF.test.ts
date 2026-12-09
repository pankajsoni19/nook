import { describe, expect, test } from "bun:test";
import { agentRefusalText } from "../shared/messages";
import { postNoticeOf } from "../src/messages/storeModel";

/** MSG-F (docs/plan/MESSAGES.md §11): the client models behind this wave's screens. */

describe("1a: a post's notice carries the server's wait", () => {
  test("a refusal with retryAfterS keeps it; the words say it", () => {
    const notice = postNoticeOf({ agent: { refused: "YOUR_LIMIT", window: "minute", retryAfterS: 95 } });
    expect(notice).toEqual({ notInChannel: [], warnings: [], agent: "YOUR_LIMIT", agentWindow: "minute", agentRetryAfterS: 95 });
    expect(agentRefusalText(notice.agent!, notice.agentWindow, notice.agentRetryAfterS)).toBe("You've just asked agents here twice. Try again in about 2 minutes.");
  });

  test("no wait, a zero, a negative or a non-number: none (the sentence falls back to the window's longest)", () => {
    for (const retryAfterS of [undefined, 0, -5, Number.NaN, "60" as unknown as number]) {
      expect(postNoticeOf({ agent: { refused: "YOUR_LIMIT", window: "minute", retryAfterS } }).agentRetryAfterS).toBeNull();
    }
  });

  test("a started run or no agent at all leaves no refusal", () => {
    expect(postNoticeOf({ agent: { started: true, messageId: "m" } })).toEqual({ notInChannel: [], warnings: [], agent: null, agentWindow: null, agentRetryAfterS: null });
    expect(postNoticeOf({}).agent).toBeNull();
  });
});
