import { expect } from "bun:test";
import { createUser, db, origin, request, type Session } from "./harness";

/** Shared helpers for the Messages MSG-B tests (tests/messagesDms|Mentions|Search|Reactions.test.ts). */

export type Json = Record<string, any>;

export const api = async (session: Session | null, method: string, path: string, body?: unknown) => {
  const payload = body === undefined && method !== "GET" ? {} : body;
  const response = await request(path, { method, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) }, session ?? undefined);
  const text = await response.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: response.status, body: json as Json, headers: response.headers };
};

let counter = 0;
export const uniqueName = (base: string) => `${base}-${++counter}-${Math.random().toString(36).slice(2, 7)}`;

export const setRole = (session: Session, role: string) => db.query("UPDATE users SET role = ? WHERE id = ?").run(role, session.userId);

export async function person(label: string, role: "admin" | "member" | "viewer" | "guest" = "member") {
  const session = await createUser(`${label} ${Math.random().toString(36).slice(2, 6)}`);
  setRole(session, role);
  return session;
}

export async function newChannel(session: Session, body: Json = {}) {
  const created = await api(session, "POST", "/messages/channels", { name: uniqueName("chan"), ...body });
  expect(created.status).toBe(201);
  return created.body.channel as Json;
}

export async function post(session: Session, channelId: string, markdown: string, extra: Json = {}) {
  const posted = await api(session, "POST", `/messages/channels/${channelId}/messages`, { markdown, ...extra });
  expect([200, 201]).toContain(posted.status);
  return posted.body as Json;
}

export async function openDm(session: Session, others: Session[]) {
  const opened = await api(session, "POST", "/messages/dms", { userIds: others.map((other) => other.userId) });
  expect([200, 201]).toContain(opened.status);
  return opened.body.channel as Json;
}

export const mention = (session: Session, name = "Someone") => `@[${name}](user:${session.userId})`;
export const channelMention = (channelId: string) => `@[channel](channel:${channelId})`;

/** The person's Messages bell rows (module rows only). */
export const bellRows = (userId: string) => db.query("SELECT title, topic, href, dedupe_key, read_at, body FROM notifications WHERE user_id = ? AND module = 'messages' ORDER BY created_at")
  .all(userId) as Array<{ title: string; topic: string; href: string; dedupe_key: string; read_at: string | null; body: string | null }>;

export type Frame = { id: string | null; event: string; data: Json };

/** Opens GET /api/messages/events and collects frames until closed. */
export async function openStream(session: Session) {
  const controller = new AbortController();
  const response = await fetch(`${origin}/api/messages/events`, { headers: { Cookie: session.cookie, Origin: origin }, signal: controller.signal });
  const frames: Frame[] = [];
  let buffer = "";
  const pump = (async () => {
    if (!response.body || response.status !== 200) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index: number;
        while ((index = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const lines = chunk.split("\n");
          const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
          if (!event) continue;
          const data = lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}";
          frames.push({ id: lines.find((line) => line.startsWith("id: "))?.slice(4) ?? null, event, data: JSON.parse(data) });
        }
      }
    } catch { /* aborted */ }
  })();
  const waitFor = async (predicate: (frame: Frame) => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const found = frames.find(predicate);
      if (found) return found;
      await Bun.sleep(20);
    }
    return null;
  };
  return { response, frames, waitFor, close: async () => { controller.abort(); await pump; } };
}
