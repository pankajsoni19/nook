import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { origin, request, type Session } from "./support/harness";
import { api, person, uniqueName, type Json } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { setSseTimingForTests } = await import("../server/longRequests");
const { lastEventId } = await import("../server/messages/events");
const { setMentionablesWindowForTests } = await import("../server/messages/mentionables");

/**
 * T809 (docs/plan/MESSAGES.md §11.3): when who can be @-mentioned may have changed (an agent's sharing,
 * an agent deleted, Chat's roles, a provider added or removed), every open Messages stream gets one
 * content-free `mentionables.changed` frame: no id (it is not an event-log row), `data: {}`, no names.
 */

retireUsersAfterFile();
let admin: Session;
let asha: Session;
let bo: Session;
let restoreTiming: () => void;
let restoreWindow: () => void;

type Frame = { id: string | null; event: string; data: string };
async function openStream(session: Session) {
  const controller = new AbortController();
  const response = await fetch(`${origin}/api/messages/events`, { headers: { Cookie: session.cookie, Origin: origin }, signal: controller.signal });
  expect(response.status).toBe(200);
  const frames: Frame[] = [];
  const pump = (async () => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const lines = buffer.slice(0, index).split("\n");
          buffer = buffer.slice(index + 2);
          const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
          if (event) frames.push({ id: lines.find((line) => line.startsWith("id: "))?.slice(4) ?? null, event, data: lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "" });
        }
      }
    } catch { /* aborted */ }
  })();
  const changes = () => frames.filter((frame) => frame.event === "mentionables.changed");
  const waitForChanges = async (count: number, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end && changes().length < count) await Bun.sleep(20);
    return changes().length;
  };
  return { frames, changes, waitForChanges, close: async () => { controller.abort(); await pump; } };
}

beforeAll(async () => {
  restoreTiming = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 });
  // One frame per change here: the 5 s coalescing (D1603) is covered in messagesMentionablesCoalesce.test.ts.
  restoreWindow = setMentionablesWindowForTests(0);
  admin = await person("Mf Admin", "admin");
  asha = await person("Mf Asha");
  bo = await person("Mf Bo");
});
afterAll(() => { restoreTiming(); restoreWindow(); });

describe("T809 the live @ list", () => {
  test("provider added, agent shared, Chat's roles changed, agent deleted, provider removed: one content-free frame each, not in the log", async () => {
    const stream = await openStream(bo);
    const other = await openStream(asha);
    const logBefore = lastEventId();
    let expected = 0;
    const step = async (what: string, write: () => Promise<unknown>) => {
      await write();
      expected += 1;
      expect({ what, frames: await stream.waitForChanges(expected) }).toEqual({ what, frames: expected });
    };
    let providerId = "";
    let agentId = "";
    await step("provider added", async () => {
      const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Mf"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-mentionables-00000001", defaultModel: "m-1" });
      expect(provider.status).toBe(201);
      providerId = provider.body.provider.id;
    });
    const agent = await api(asha, "POST", "/agents", { name: "Mf Helper", systemPrompt: "MF-SYSTEM", providerId });
    expect(agent.status).toBe(201);
    agentId = agent.body.agent.id;
    await step("agent shared", async () => {
      const current = await api(asha, "GET", `/agents/${agentId}/access`);
      const shared = await request(`/agents/${agentId}/access`, { method: "PUT", headers: { "If-Match": current.body.etag }, body: JSON.stringify({ audience: "selected", people: [{ id: bo.userId, level: "view" }], groups: [] }) }, asha);
      expect(shared.status).toBe(200);
    });
    const settings = (await api(admin, "GET", "/agents/admin/settings")).body.settings as Json;
    await step("Chat's roles changed", async () => {
      const written = await api(admin, "PUT", "/agents/admin/settings", { chatRoles: ["admin", "member"], expectedRevision: settings.revision });
      expect(written.status).toBe(200);
      const back = await api(admin, "PUT", "/agents/admin/settings", { chatRoles: settings.chatRoles, expectedRevision: written.body.settings.revision });
      expect(back.status).toBe(200);
      // Two writes together may arrive as one frame or two.
      if ((await stream.waitForChanges(expected + 1, 300)) > expected) expected += 1;
    });
    await step("agent deleted", async () => expect((await api(asha, "DELETE", `/agents/${agentId}`)).status).toBe(200));
    await step("provider removed", async () => expect((await api(admin, "DELETE", `/agents/admin/providers/${providerId}`)).status).toBeLessThan(300));
    // A settings write that leaves Chat's roles alone sends nothing.
    const now = (await api(admin, "GET", "/agents/admin/settings")).body.settings as Json;
    expect((await api(admin, "PUT", "/agents/admin/settings", { agentsPerUser: now.agentsPerUser, expectedRevision: now.revision })).status).toBe(200);
    await Bun.sleep(300);
    expect(stream.changes().length).toBe(expected);
    // Content-free, every stream, no log row.
    for (const frame of stream.changes()) expect(frame).toEqual({ id: null, event: "mentionables.changed", data: "{}" });
    expect(other.changes().length).toBe(expected);
    expect(lastEventId()).toBe(logBefore);
    await stream.close();
    await other.close();
  });
});
