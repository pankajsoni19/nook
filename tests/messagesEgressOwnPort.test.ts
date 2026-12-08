import { afterEach, describe, expect, test } from "bun:test";
import "./support/harness";

const { agentNet, egressFetch, resolveEgressTarget } = await import("../server/agents/egress");
const { addressIsThisNook } = await import("../server/messages/webhooks");

/**
 * The MSG-D leftover taken in MSG-E (D1588, T792's residual): the egress guard refuses an address on
 * this instance's own port, or loopback on an origin's port, on the SAME resolution it pins the
 * connection to (`refuse`), so a name that answers a public address to a first check and a loopback one
 * to the connect can no longer reach Nook. Callers that pass no `refuse` behave exactly as before.
 */

const original = { resolve: agentNet.resolve, fetch: agentNet.fetch };
afterEach(() => { agentNet.resolve = original.resolve; agentNet.fetch = original.fetch; });
const CAPS = { maxBytes: 1024, firstByteMs: 1000, idleMs: 1000, totalMs: 2000 };

describe("D1588: the own-port check on the pinned resolution", () => {
  test("without `refuse` nothing changes; with it, a listed host resolving to loopback on an origin's port is refused", async () => {
    agentNet.resolve = async () => ["127.0.0.1"];
    // 443 is the port of one of this Nook's origins (https) but not the port it listens on.
    const url = "https://selfie.test/hook";
    expect((await resolveEgressTarget(url, ["selfie.test"])).addresses).toEqual(["127.0.0.1"]);
    await expect(resolveEgressTarget(url, ["selfie.test"], undefined, { refuse: addressIsThisNook })).rejects.toMatchObject({ code: "URL_REFUSED" });
    // Another private host on 443 stays allowed when listed (an internal receiver behind the same proxy port).
    agentNet.resolve = async () => ["10.0.0.5"];
    expect((await resolveEgressTarget("https://inside.test/hook", ["inside.test"], undefined, { refuse: addressIsThisNook })).addresses).toEqual(["10.0.0.5"]);
  });

  test("a rebinding host (public to the first check, loopback to the connect) is refused at connect time, before any request", async () => {
    let lookups = 0;
    agentNet.resolve = async () => (lookups++ === 0 ? ["93.184.216.34"] : ["127.0.0.1"]);
    const requested: string[] = [];
    agentNet.fetch = async (target: string) => { requested.push(target); return new Response("ok"); };
    // A separate check made first would see the public address (that helper is gone, MSG-E review finding 7)…
    expect((await resolveEgressTarget("https://rebind.test/hook", ["rebind.test"])).addresses.some((address) => addressIsThisNook(address, 443))).toBe(false);
    // …and the connection's own resolution is the one refused now.
    await expect(egressFetch("https://rebind.test/hook", { method: "POST", body: "{}" }, CAPS, { allowlist: ["rebind.test"], refuse: addressIsThisNook })).rejects.toMatchObject({ code: "URL_REFUSED" });
    expect(requested).toEqual([]);
    // Without `refuse` (every other caller) the same answer is connected to, as before (listed private host).
    lookups = 1;
    const response = await egressFetch("https://rebind.test/hook", { method: "POST", body: "{}" }, CAPS, { allowlist: ["rebind.test"] });
    response.cancel();
    expect(requested).toHaveLength(1);
  });
});
