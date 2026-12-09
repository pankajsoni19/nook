import { afterEach, expect, spyOn, test } from "bun:test";
import { buildWatch, BUILD_HEADER } from "../src/update/buildWatch";
import { followChatUpdates, followRun } from "../src/chat/chatApi";
import { exportEnvironment } from "../src/vault/vaultApi";

/**
 * The update notice reads the build the server serves (X-Nook-Build) from every API answer. Chat's
 * two streams and the Vault export use their own `fetch`, not api(): they hand their responses to the
 * same `noteResponseBuild`, a stream as soon as its headers arrive, and send the same requests as before.
 */
const original = globalThis.fetch;
afterEach(() => { globalThis.fetch = original; });

type Seen = { url: string; init: RequestInit | undefined };
function serve(make: () => Response) {
  const seen: Seen[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    return make();
  }) as typeof fetch;
  return seen;
}
const stream = (frames: string[]) => new ReadableStream<Uint8Array>({
  start(controller) {
    for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
    controller.close();
  }
});

test("a run's event stream reports the build from its headers, before its body is read", async () => {
  const report = spyOn(buildWatch, "report");
  try {
    let reportedBeforeBody = false;
    const seen = serve(() => new Response(stream(["id: 1\nevent: done\ndata: {}\n\n"]), { headers: { "Content-Type": "text/event-stream", [BUILD_HEADER]: "build-new" } }));
    const signal = new AbortController().signal;
    // The first event is handed on while the body is read: the build was reported before it.
    expect(await followRun("r1", 0, () => { reportedBeforeBody = report.mock.calls.length > 0; }, signal)).toBe("ended");
    expect(report.mock.calls).toEqual([["build-new"]]);
    expect(reportedBeforeBody).toBe(true);
    // The request is unchanged: same URL, headers, credentials and signal.
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("/api/runs/r1/events?after=0");
    expect(seen[0]!.init).toMatchObject({ credentials: "same-origin", signal });
    expect((seen[0]!.init!.headers as Record<string, string>).Accept).toBe("text/event-stream");
  } finally { report.mockRestore(); }
});

test("a chat's update stream and an error answer report the build too", async () => {
  const report = spyOn(buildWatch, "report");
  try {
    serve(() => new Response(stream(["event: gone\ndata: {}\n\n"]), { headers: { "Content-Type": "text/event-stream", [BUILD_HEADER]: "build-2" } }));
    await followChatUpdates("c1", 3, () => undefined, new AbortController().signal).catch(() => undefined);
    expect(report.mock.calls).toEqual([["build-2"]]);
    serve(() => Response.json({ error: "Not found" }, { status: 404, headers: { [BUILD_HEADER]: "build-3" } }));
    await expect(followRun("r2", 0, () => undefined, new AbortController().signal)).rejects.toThrow("Not found");
    expect(report.mock.calls.at(-1)).toEqual(["build-3"]);
  } finally { report.mockRestore(); }
});

test("the Vault export reports the build and still returns the file", async () => {
  const report = spyOn(buildWatch, "report");
  try {
    const seen = serve(() => new Response("A=1\n", { headers: { "Content-Disposition": 'attachment; filename="prod.env"', "X-Vault-Export-Count": "1", [BUILD_HEADER]: "build-4" } }));
    const file = await exportEnvironment("v1", "e1", "dotenv", false);
    expect(file.fileName).toBe("prod.env");
    expect(file.count).toBe(1);
    expect(report.mock.calls).toEqual([["build-4"]]);
    expect(seen[0]!.init).toEqual({ credentials: "same-origin" });
  } finally { report.mockRestore(); }
});
