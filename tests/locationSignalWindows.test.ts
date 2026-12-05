import { afterAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { subscribeHistoryWrites } from "../src/shell/locationSignal";

/**
 * The history signal wraps the history of the window it meets. One `bun test` process gives every
 * DOM test file a fresh happy-dom window while modules stay loaded: a once-only wrap stayed on the
 * first file's window, so later files' module hosts never heard a pushState and waited out their
 * timeouts (and the hung act() spilled into every file after them).
 */

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve));

afterAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

test("a history write is told on each new window, not only the first one met", async () => {
  for (const url of ["http://nook.test/one", "http://nook.test/two"]) {
    GlobalRegistrator.register({ url });
    const heard: string[] = [];
    const stop = subscribeHistoryWrites(() => { heard.push(window.location.pathname); });
    window.history.pushState(null, "", "/moved");
    await flush();
    expect(heard).toEqual(["/moved"]);
    stop();
    await GlobalRegistrator.unregister();
  }
});
