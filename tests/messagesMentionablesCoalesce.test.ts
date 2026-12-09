import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { db, origin, request, type Session } from "./support/harness";
import { api, bareUser, person, uniqueName } from "./support/messagesKit";
import { retireUsersAfterFile } from "./support/retireUsers";

const { setSseTimingForTests } = await import("../server/longRequests");
const { MENTIONABLES_COALESCE_MS, mentionablesChanged, mentionablesVersion, setMentionablesWindowForTests } = await import("../server/messages/mentionables");
const { mentionablesListenerCount } = await import("../server/messages/stream");
const { deleteProvider } = await import("../server/agents/providers");

/**
 * Review F, M2 (D1603): `mentionables.changed` is bounded. A share write that changes nothing sends no
 * frame; the instance bumps at most once per 5 s with one trailing bump, so a burst of 50 writes gives
 * each stream at most two frames and the last change is never lost; the wake runs no event-log query;
 * a closed stream stops listening.
 */

retireUsersAfterFile();
let admin: Session;
let asha: Session;
let bo: Session;
let providerId: string;
let agentId: string;
let restoreTiming: () => void;

type Frame = { event: string; at: number };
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
          const event = buffer.slice(0, index).split("\n").find((line) => line.startsWith("event: "))?.slice(7);
          buffer = buffer.slice(index + 2);
          if (event) frames.push({ event, at: Date.now() });
        }
      }
    } catch { /* aborted */ }
  })();
  await Bun.sleep(50);
  const changes = () => frames.filter((frame) => frame.event === "mentionables.changed");
  return { changes, close: async () => { controller.abort(); await pump; } };
}

const share = async (people: Array<{ id: string; level: string }>) => {
  const current = await api(asha, "GET", `/agents/${agentId}/access`);
  const body = people.length ? { audience: "selected", people, groups: [] } : { audience: "private", people: [], groups: [] };
  const written = await request(`/agents/${agentId}/access`, { method: "PUT", headers: { "If-Match": current.body.etag }, body: JSON.stringify(body) }, asha);
  expect(written.status).toBe(200);
};

beforeAll(async () => {
  restoreTiming = setSseTimingForTests({ pingMs: 200, accessCheckMs: 200 });
  admin = await person("Mco Admin", "admin");
  asha = await person("Mco Asha");
  bo = await person("Mco Bo");
  const provider = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Mco"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-mentionables-coalesce-1", defaultModel: "m-1" });
  expect(provider.status).toBe(201);
  providerId = provider.body.provider.id;
  const agent = await api(asha, "POST", "/agents", { name: "Mco Helper", systemPrompt: "MCO-SYSTEM", providerId });
  expect(agent.status).toBe(201);
  agentId = agent.body.agent.id;
});
afterAll(() => {
  restoreTiming();
  db.query("UPDATE agents SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), agentId);
  deleteProvider(admin.userId, providerId);
});

describe("M2 mentionables.changed is bounded", () => {
  test("the window is 5 s; changes inside it ride on one trailing bump, none is lost", async () => {
    expect(MENTIONABLES_COALESCE_MS).toBe(5_000);
    const restore = setMentionablesWindowForTests(150);
    try {
      const start = mentionablesVersion();
      mentionablesChanged();
      expect(mentionablesVersion()).toBe(start + 1);
      for (let n = 0; n < 49; n += 1) mentionablesChanged();
      expect(mentionablesVersion()).toBe(start + 1);
      await Bun.sleep(250);
      expect(mentionablesVersion()).toBe(start + 2);
      await Bun.sleep(250);
      expect(mentionablesVersion()).toBe(start + 2);
    } finally {
      restore();
    }
  });

  test("a share write that changes nothing sends no frame; one that changes access sends one", async () => {
    const restore = setMentionablesWindowForTests(0);
    const stream = await openStream(bo);
    try {
      await share([{ id: bo.userId, level: "view" }]);
      await Bun.sleep(300);
      expect(stream.changes().length).toBe(1);
      const version = mentionablesVersion();
      await share([{ id: bo.userId, level: "view" }]);
      await Bun.sleep(300);
      expect(mentionablesVersion()).toBe(version);
      expect(stream.changes().length).toBe(1);
    } finally {
      await stream.close();
      restore();
    }
  });

  test("50 share writes in a burst: at most two frames per stream, the last one after the last write", async () => {
    const restore = setMentionablesWindowForTests(MENTIONABLES_COALESCE_MS);
    const streams = [await openStream(bo), await openStream(asha)];
    try {
      for (let n = 0; n < 50; n += 1) await share(n % 2 ? [] : [{ id: bo.userId, level: "view" }]);
      const lastWrite = Date.now();
      const end = Date.now() + MENTIONABLES_COALESCE_MS + 2_000;
      while (Date.now() < end && streams.some((stream) => !stream.changes().some((frame) => frame.at >= lastWrite))) await Bun.sleep(50);
      await Bun.sleep(300);
      for (const stream of streams) {
        const frames = stream.changes();
        expect(frames.length).toBeGreaterThanOrEqual(1);
        expect(frames.length).toBeLessThanOrEqual(2);
        expect(frames.at(-1)!.at).toBeGreaterThanOrEqual(lastWrite);
      }
    } finally {
      for (const stream of streams) await stream.close();
      restore();
    }
  }, 20_000);

  test("L3: rename, restore from the Bin, a provider's chat switch, a role change and a block each send a frame; an edit that keeps the name sends none", async () => {
    const restore = setMentionablesWindowForTests(0);
    const stream = await openStream(bo);
    const { setRole, blockUser, unblockUser } = await import("../server/team/service");
    const target = bareUser("Mco Target");
    let expected = 0;
    const step = async (what: string, write: () => unknown, frames = 1) => {
      await write();
      expected += frames;
      const end = Date.now() + 2_000;
      while (Date.now() < end && stream.changes().length < expected) await Bun.sleep(20);
      await Bun.sleep(150);
      expect({ what, frames: stream.changes().length }).toEqual({ what, frames: expected });
    };
    try {
      const revision = async () => (await api(asha, "GET", `/agents/${agentId}`)).body.agent.revision as number;
      await step("renamed", async () => expect((await api(asha, "PATCH", `/agents/${agentId}`, { name: "Mco Helper Two", expectedRevision: await revision() })).status).toBe(200));
      await step("prompt edited", async () => expect((await api(asha, "PATCH", `/agents/${agentId}`, { systemPrompt: "MCO-OTHER", expectedRevision: await revision() })).status).toBe(200), 0);
      await step("binned", async () => expect((await api(asha, "DELETE", `/agents/${agentId}`)).status).toBe(200));
      await step("restored", async () => expect((await api(asha, "POST", `/bin/agent/${agentId}/restore`)).status).toBe(200));
      // A second provider (never the default, so its chat may be turned off).
      let spareId = "";
      await step("provider added", async () => {
        const spare = await api(admin, "POST", "/agents/admin/providers", { name: uniqueName("Mco2"), baseUrl: "http://127.0.0.1:9/v1", apiKey: "sk-test-mentionables-coalesce-2", defaultModel: "m-1" });
        expect(spare.status).toBe(201);
        spareId = spare.body.provider.id;
      });
      const providerRevision = async () => (await api(admin, "GET", `/agents/admin/providers/${spareId}`)).body.provider.revision as number;
      try {
        await step("provider chat off", async () => expect((await api(admin, "PATCH", `/agents/admin/providers/${spareId}`, { compat: { chat: false }, expectedRevision: await providerRevision() })).status).toBe(200));
        await step("provider renamed (chat unchanged)", async () => expect((await api(admin, "PATCH", `/agents/admin/providers/${spareId}`, { name: uniqueName("Mco3"), expectedRevision: await providerRevision() })).status).toBe(200), 0);
        await step("provider chat on", async () => expect((await api(admin, "PATCH", `/agents/admin/providers/${spareId}`, { compat: { chat: true }, expectedRevision: await providerRevision() })).status).toBe(200));
      } finally {
        await step("provider removed", () => deleteProvider(admin.userId, spareId));
      }
      await step("role changed", () => setRole({ id: admin.userId, role: "admin" }, target.userId, { role: "viewer", expectedRole: "member" }, { via: "web" }));
      await step("blocked", () => blockUser({ id: admin.userId, role: "admin" }, target.userId, null, { via: "web" }));
      await step("unblocked", () => unblockUser({ id: admin.userId, role: "admin" }, target.userId, { via: "web" }));
    } finally {
      await stream.close();
      restore();
    }
  });

  test("the wake runs no event-log query; a closed stream stops listening", async () => {
    const restore = setMentionablesWindowForTests(0);
    // The previous tests' streams end when the server sees their abort: wait until none is left over.
    const settle = Date.now() + 3_000;
    while (Date.now() < settle && mentionablesListenerCount() > 0) await Bun.sleep(20);
    const listeners = mentionablesListenerCount();
    const stream = await openStream(bo);
    expect(mentionablesListenerCount()).toBe(listeners + 1);
    await Bun.sleep(300);
    const seen: string[] = [];
    const original = db.query;
    (db as unknown as { query: typeof db.query }).query = ((sql: string) => {
      if (/FROM message_events e/.test(sql)) seen.push(sql);
      return original.call(db, sql);
    }) as typeof db.query;
    try {
      mentionablesChanged();
      const end = Date.now() + 2_000;
      while (Date.now() < end && !stream.changes().length) await Bun.sleep(10);
      expect(stream.changes().length).toBe(1);
      expect(seen).toEqual([]);
    } finally {
      delete (db as unknown as { query?: unknown }).query;
      await stream.close();
      restore();
    }
    const end = Date.now() + 2_000;
    while (Date.now() < end && mentionablesListenerCount() !== listeners) await Bun.sleep(20);
    expect(mentionablesListenerCount()).toBe(listeners);
  });
});
