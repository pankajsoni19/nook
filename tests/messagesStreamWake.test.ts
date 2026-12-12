import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SSEStreamingApi } from "hono/streaming";
import type { Session } from "./support/harness";
import { newChannel, openStream, person } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { setSseTimingForTests } = await import("../server/longRequests");
const { appendEvent, wakeStreams } = await import("../server/messages/events");
const { setStreamQueryProbeForTests } = await import("../server/messages/stream");

/**
 * MSG-K (D1623): a write that lands while the Messages stream writes its `: ping` (its waker is unset
 * then), or while it reads the log between a wake and its ping, still reaches the client at once, not
 * at the next timer tick. The ping write is intercepted on hono's SSE stream class so the write lands
 * exactly inside that await; the timer tick is long, so a lost wake would show as a late frame.
 */

retireUsersAfterFile();
const TICK_MS = 700;
const PROMPT_MS = 300;
let asha: Session;
let restoreTiming: () => void;
const originalWrite = SSEStreamingApi.prototype.write;
let onPing: (() => void) | null = null;

beforeAll(async () => {
  restoreTiming = setSseTimingForTests({ pingMs: TICK_MS, accessCheckMs: TICK_MS });
  SSEStreamingApi.prototype.write = function (this: SSEStreamingApi, input: string | Uint8Array) {
    if (input === ": ping\n\n" && onPing) { const hook = onPing; onPing = null; hook(); }
    return originalWrite.call(this, input);
  };
  await person("Sw Admin", "admin");
  asha = await person("Sw Asha");
});
afterAll(() => {
  SSEStreamingApi.prototype.write = originalWrite;
  onPing = null;
  setStreamQueryProbeForTests(null);
  restoreTiming();
});

/** Appends a `channel.updated` row and wakes the streams, as a committed write does. */
const touch = (channelId: string) => { appendEvent({ channelId, type: "channel.updated" }); wakeStreams(); return Date.now(); };

describe("the Messages stream never loses a wake", () => {
  test("a write landing during the ping's write is sent at once", async () => {
    const stream = await openStream(asha);
    const channel = await newChannel(asha);
    try {
      expect(await stream.waitFor((frame) => frame.event === "channel.created" && frame.data.channelId === channel.id)).not.toBeNull();
      const before = stream.frames.length;
      let landed = 0;
      onPing = () => { landed = touch(channel.id); };
      const frame = await stream.waitFor((item, index = stream.frames.indexOf(item)) => index >= before && item.event === "channel.updated" && item.data.channelId === channel.id, TICK_MS * 3);
      expect(landed).toBeGreaterThan(0);
      expect(frame).not.toBeNull();
      expect(Date.now() - landed).toBeLessThan(PROMPT_MS);
    } finally { await stream.close(); }
  });

  test("a write landing while the stream reads the log, before its ping, is sent at once", async () => {
    const stream = await openStream(asha);
    const channel = await newChannel(asha);
    try {
      expect(await stream.waitFor((frame) => frame.event === "channel.created" && frame.data.channelId === channel.id)).not.toBeNull();
      const before = stream.frames.length;
      let landed = 0;
      // The next read of the log (a timer tick's wake is not a read; the write below causes the first).
      setStreamQueryProbeForTests((userId) => {
        if (userId !== asha.userId || landed) return;
        landed = touch(channel.id);
      });
      // Wakes the stream into its read, where the probe lands a second write mid-pass.
      touch(channel.id);
      const second = async () => stream.frames.filter((item, index) => index >= before && item.event === "channel.updated" && item.data.channelId === channel.id).length;
      const end = Date.now() + TICK_MS * 3;
      while (Date.now() < end && (await second()) < 2) await Bun.sleep(10);
      setStreamQueryProbeForTests(null);
      expect(await second()).toBe(2);
      expect(Date.now() - landed).toBeLessThan(PROMPT_MS);
    } finally { await stream.close(); }
  });
});
