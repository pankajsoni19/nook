import { describe, expect, test } from "bun:test";
import {
  attachRefusal, busyUpload, claimLocalPreviews, createUploadLimiter, dropRefusal, forgetLocalPreview, LOCAL_PREVIEWS_MAX_BYTES, localPreview, localPreviewSize, noAttachText, oversizeText,
  rememberLocalPreview, resetLocalPreviewsForTests, retryQueued, sendGate, uploadRetryDelay, UPLOADS_IN_FLIGHT, withoutPeriod, type QueuedFile
} from "../src/messages/attachModel";

/**
 * Messages review C fixes, client models (docs/plan/MESSAGES.md §8): the upload line (A1), the image
 * preview cache's bound (B7), drops where files cannot go (B8), and the smaller C items' pure parts.
 */

const queued = (key: string, extra: Partial<QueuedFile> = {}): QueuedFile => ({ key, name: `${key}.png`, size: 10, mime: "image/png", status: "done", progress: 1, documentId: `doc-${key}`, error: null, previewUrl: null, width: null, height: null, confirmed: false, source: "upload", ...extra });

/** A started upload the test settles by hand. */
function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the upload line (review C A1)", () => {
  test("ten files: never more than three at once, started in the order they were added", async () => {
    const line = createUploadLimiter(UPLOADS_IN_FLIGHT);
    const started: string[] = [];
    const pending = new Map<string, ReturnType<typeof deferred>>();
    let most = 0;
    for (let index = 0; index < 10; index += 1) {
      const key = `f${index}`;
      line.run(key, () => { started.push(key); const job = deferred(); pending.set(key, job); most = Math.max(most, line.running().length); return job.promise; });
    }
    expect(started).toEqual(["f0", "f1", "f2"]);
    expect(line.waiting()).toEqual(["f3", "f4", "f5", "f6", "f7", "f8", "f9"]);
    // Finish them one by one, in any order: the next in line starts each time.
    for (const key of ["f1", "f0", "f2", "f3", "f5", "f4", "f6", "f7", "f8", "f9"]) {
      pending.get(key)!.resolve();
      await tick();
      expect(line.running().length).toBeLessThanOrEqual(3);
    }
    expect(started).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"]);
    expect(most).toBe(3);
    expect(line.running()).toEqual([]);
  });
  test("a file removed while it waits never starts; a failure frees its slot like a success", async () => {
    const line = createUploadLimiter(3);
    const started: string[] = [];
    const jobs = new Map<string, ReturnType<typeof deferred>>();
    for (const key of ["a", "b", "c", "d", "e"]) line.run(key, () => { started.push(key); const job = deferred(); jobs.set(key, job); return job.promise; });
    line.cancel("d");
    expect(line.waiting()).toEqual(["e"]);
    jobs.get("a")!.reject(new Error("network"));
    await tick();
    expect(started).toEqual(["a", "b", "c", "e"]);
  });
  test("the same key is never queued twice; a key runs again once it has settled (a retry)", async () => {
    const line = createUploadLimiter(1);
    let runs = 0;
    const job = deferred();
    line.run("x", () => { runs += 1; return job.promise; });
    line.run("x", () => { runs += 1; return undefined; });
    expect(runs).toBe(1);
    job.resolve();
    await tick();
    line.run("x", () => { runs += 1; return undefined; });
    await tick();
    expect(runs).toBe(2);
  });
  test("a busy server (429, TOO_MANY_UPLOADS, STORAGE_BUSY) is retried with growing waits, a few times; anything else is a failure", () => {
    expect(busyUpload({ status: 429, code: "TOO_MANY_UPLOADS" })).toBe(true);
    expect(busyUpload({ status: 503, code: "STORAGE_BUSY" })).toBe(true);
    expect(busyUpload({ status: 413, code: "FILE_TOO_LARGE" })).toBe(false);
    expect(busyUpload({ status: 0, code: null })).toBe(false);
    expect(busyUpload(new DOMException("Upload canceled", "AbortError"))).toBe(false);
    const waits = [0, 1, 2, 3, 4].map(uploadRetryDelay);
    expect(waits.every((wait) => typeof wait === "number")).toBe(true);
    expect(waits).toEqual([...waits].sort((left, right) => left! - right!));
    expect(uploadRetryDelay(5)).toBeNull();
  });
  test("waiting files hold Send like uploading ones; Retry puts a failed file back in line", () => {
    expect(sendGate([queued("a", { status: "waiting" }), queued("b", { status: "uploading" }), queued("c")], true)).toEqual({ canSend: false, reason: "Uploading 2 files…" });
    expect(retryQueued([queued("a", { status: "failed", error: "x" })], "a")[0]).toMatchObject({ status: "waiting", progress: 0, error: null });
  });
  test("the busy message's own period is not doubled", () => {
    expect(withoutPeriod("Too many uploads at once. Retry in a moment.")).toBe("Too many uploads at once. Retry in a moment");
    expect(`x did not upload: ${withoutPeriod("Too many uploads at once. Retry in a moment.")}.`).not.toContain("..");
  });
  test("a file over the server's limit is refused before it is sent, naming the limit", () => {
    const mb = (bytes: number) => `${Math.round(bytes / 1048576)} MB`;
    expect(oversizeText(200 * 1048576, 100 * 1048576, mb)).toBe("Larger than the 100 MB limit");
    expect(oversizeText(5, 100 * 1048576, mb)).toBeNull();
    expect(oversizeText(5_000_000_000, null, mb)).toBeNull();
  });
});

describe("local image previews are bounded (review C B7)", () => {
  test("by total size, least recently used first", () => {
    resetLocalPreviewsForTests();
    const big = "x".repeat(8 * 1024 * 1024);
    rememberLocalPreview("a", big);
    rememberLocalPreview("b", big);
    rememberLocalPreview("c", big);
    expect(localPreview("a")).toBe(big); // used: now the most recent
    rememberLocalPreview("d", big);
    expect(localPreviewSize().bytes).toBeLessThanOrEqual(LOCAL_PREVIEWS_MAX_BYTES);
    expect(localPreview("b")).toBeNull();
    expect(localPreview("a")).toBe(big);
    expect(localPreview("d")).toBe(big);
    resetLocalPreviewsForTests();
  });
  test("a removed chip's preview goes; another person on the tab starts with none", () => {
    resetLocalPreviewsForTests();
    claimLocalPreviews("me");
    rememberLocalPreview("a", "data:a");
    rememberLocalPreview("b", "data:b");
    forgetLocalPreview("a");
    expect(localPreview("a")).toBeNull();
    claimLocalPreviews("me");
    expect(localPreview("b")).toBe("data:b");
    claimLocalPreviews("someone-else");
    expect(localPreview("b")).toBeNull();
    expect(localPreviewSize()).toEqual({ count: 0, bytes: 0 });
    resetLocalPreviewsForTests();
  });
});

describe("drops where files cannot go (review C B8) and the role wording", () => {
  test("each refusal says why", () => {
    const open = { archived: false, canPost: true, canJoin: false, canAttach: true, role: "member" };
    expect(dropRefusal(open)).toBeNull();
    expect(dropRefusal({ ...open, archived: true })).toBe("This channel is archived: nobody can post in it.");
    expect(dropRefusal({ ...open, canPost: false, canJoin: true })).toBe("Join the channel to share files in it.");
    expect(dropRefusal({ ...open, canPost: false })).toBe("You can read this conversation but not post in it.");
    expect(dropRefusal({ ...open, gone: true })).toBe("This thread isn't available.");
    expect(dropRefusal({ ...open, canAttach: false, role: "guest" })).toBe("Guests can't attach files.");
    expect(dropRefusal({ ...open, canAttach: false, role: "viewer" })).toBe("Viewers can't attach files.");
    expect(dropRefusal({ ...open, loaded: false })).toBe("This conversation is still loading.");
  });
  test("the attach refusal names the role", () => {
    expect(noAttachText("guest")).toBe("Guests can't attach files.");
    expect(attachRefusal(false, 0, "viewer")).toBe("Viewers can't attach files. You can still send text.");
    expect(attachRefusal(false, 0)).toBe("You can't attach files here. You can still send text.");
  });
});
