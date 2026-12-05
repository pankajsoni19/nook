import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { parseJson } from "../validation";
import type { ModuleRouter } from "../workspaceRegistry";
import { CREATABLE_CHANNEL_KINDS, MEMBER_ROLES, MESSAGE_LIMITS } from "../../shared/messages";
import { memberChannelsForPicker, memberDmsForPicker } from "./access";
import { mentionLookupRetryAfter } from "../people/mentions";
import { dmCandidates } from "./people";
import { searchRetryAfter } from "./search";
import { followedThreads, hideConversation, markThreadRead, mentionable, mentionsOf, openDm, resetDmCreateLimit, searchMessages, setFollow } from "./reach";
import { eventStream } from "./stream";
import {
  addableUsers, addMembers, bootstrap, unreadCounts, browseChannels, createChannel, deleteMessage, editMessage, joinChannel, leaveChannel, listMembers, markRead, markUnread,
  MessagesError, postMessage, readChannel, readMessage, removeMember, setMemberRole, thread, timeline, updateChannel
} from "./service";

/**
 * The Messages HTTP API (docs/plan/MESSAGES.md §5.3), behind every session, CSRF, two-factor, and role
 * write guard. Viewers and guests post, edit and delete their own messages, react, mark read, and
 * leave in channels they are members of; viewers may also join public channels (registered read-only
 * writes, D1508); the service checks membership on each.
 */

type Handler = (c: Context<AppEnv>) => unknown | Promise<unknown>;

export function respondError(c: Context<AppEnv>, error: unknown) {
  if (error instanceof MessagesError) {
    if (error.status === 404) return c.json({ error: "Not found", code: "NOT_FOUND" }, 404);
    if (error.status === 429 && typeof error.details?.retryAfter === "number") c.header("Retry-After", String(error.details.retryAfter));
    return c.json({ error: error.message, code: error.code, ...error.details }, error.status);
  }
  const coded = error as { status?: unknown; message?: string; code?: string; body?: () => Record<string, unknown> };
  if (error instanceof Error && typeof coded.status === "number" && coded.status >= 400 && coded.status < 500 && typeof coded.body === "function") return c.json(coded.body(), coded.status as 400);
  if (error instanceof Error && typeof coded.status === "number" && coded.status >= 400 && coded.status < 500) return c.json({ error: error.message, ...(coded.code ? { code: coded.code } : {}) }, coded.status as 400);
  throw error;
}

const handle = (fn: Handler, status: 200 | 201 = 200) => async (c: Context<AppEnv>) => {
  try {
    const result = await fn(c);
    return result instanceof Response ? result : c.json(result as Record<string, unknown>, status);
  } catch (error) {
    return respondError(c, error);
  }
};

const userId = (c: Context<AppEnv>) => c.get("user").id;
const ref = (c: Context<AppEnv>) => c.req.param("ref") ?? "";
const seqParam = (value: string | undefined) => value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : undefined;

const channelSchema = z.object({
  name: z.string().min(1).max(MESSAGE_LIMITS.channelName),
  kind: z.enum(CREATABLE_CHANNEL_KINDS).optional(),
  topic: z.string().max(MESSAGE_LIMITS.topic).optional(),
  memberIds: z.array(z.string().uuid()).max(MESSAGE_LIMITS.addAtOnce).optional()
}).strict();
const channelPatchSchema = z.object({
  name: z.string().min(1).max(MESSAGE_LIMITS.channelName).optional(),
  topic: z.string().max(MESSAGE_LIMITS.topic).optional(),
  expectedRevision: z.number().int().min(1).optional()
}).strict();
const postSchema = z.object({
  clientId: z.string().regex(/^[A-Za-z0-9_:.-]{1,64}$/).optional(),
  markdown: z.string().min(1).max(MESSAGE_LIMITS.body),
  threadRootId: z.string().uuid().optional(),
  broadcast: z.boolean().optional()
}).strict();
const editSchema = z.object({ markdown: z.string().min(1).max(MESSAGE_LIMITS.body) }).strict();
const seqSchema = z.object({ seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict();
const empty = z.object({}).strict();

/**
 * Posts, and separately edits, a minute per person in the web app (T770); keys have their own per-key
 * limits. Edits are limited like posts: each one re-renders the message for every open stream. The
 * sidebar badge's poll (`GET /unread`, every 60 s, on focus and on a visible tab) gets a light limit.
 */
const postWindows = new Map<string, number[]>();
const editWindows = new Map<string, number[]>();
const unreadWindows = new Map<string, number[]>();
export const UNREAD_POLLS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
function retryAfter(windows: Map<string, number[]>, user: string, max: number = MESSAGE_LIMITS.postsPerMinute, time = Date.now()) {
  const since = time - WINDOW_MS;
  if (windows.size > 2000) for (const [key, stamps] of windows) if ((stamps.at(-1) ?? 0) <= since) windows.delete(key);
  const stamps = (windows.get(user) ?? []).filter((stamp) => stamp > since);
  if (stamps.length >= max) {
    windows.set(user, stamps);
    return Math.max(1, Math.ceil((stamps[0]! + WINDOW_MS - time) / 1000));
  }
  stamps.push(time);
  windows.set(user, stamps);
  return 0;
}
const rateLimited = (c: Context<AppEnv>, seconds: number) => {
  c.header("Retry-After", String(seconds));
  return c.json({ error: "Slow down a little.", code: "RATE_LIMITED", retryAfter: seconds }, 429);
};
/** Tests only: forget the post, edit, badge-poll and new-DM windows. */
export const resetMessagePostLimit = () => { postWindows.clear(); editWindows.clear(); unreadWindows.clear(); resetDmCreateLimit(); };

export const MESSAGES_READ_ONLY_WRITES = [
  { method: "POST" as const, path: "/api/messages/channels/:ref/messages", why: "post in a channel they are a member of (D1508)" },
  { method: "PATCH" as const, path: "/api/messages/messages/:id", why: "edit their own message" },
  { method: "DELETE" as const, path: "/api/messages/messages/:id", why: "delete their own message" },
  { method: "POST" as const, path: "/api/messages/channels/:ref/read", why: "own read position" },
  { method: "POST" as const, path: "/api/messages/channels/:ref/unread", why: "own read position (mark unread)" },
  { method: "POST" as const, path: "/api/messages/channels/:ref/leave", why: "leave a channel they are a member of" },
  { method: "POST" as const, path: "/api/messages/channels/:ref/join", roles: ["viewer" as const], why: "join a public channel (viewers; guests are only added)" },
  { method: "PUT" as const, path: "/api/reactions/message/:targetId/:emoji", why: "react in a channel they are a member of" },
  // MSG-B (docs/plan/MESSAGES.md §7.2, §7.5, D1537, D1540): their own conversations and their own thread state.
  { method: "POST" as const, path: "/api/messages/dms", why: "open a DM or group DM with people they may pick (D1537)" },
  { method: "POST" as const, path: "/api/messages/channels/:ref/hide", why: "close a DM they are in (own list only)" },
  { method: "PUT" as const, path: "/api/messages/messages/:id/follow", why: "follow a thread they can read (own state)" },
  { method: "DELETE" as const, path: "/api/messages/messages/:id/follow", why: "unfollow a thread (own state)" },
  { method: "POST" as const, path: "/api/messages/messages/:id/thread/read", why: "own thread read position" },
  { method: "DELETE" as const, path: "/api/reactions/message/:targetId/:emoji", why: "remove own reaction" }
];

export function registerMessagesRoutes(router: ModuleRouter) {
  router.get("/api/messages/bootstrap", handle((c) => bootstrap(userId(c))));
  router.get("/api/messages/events", (c) => eventStream(c));
  // The sidebar badge outside Messages (D1536): your own counts, polled like the bell.
  router.get("/api/messages/unread", handle((c) => {
    const wait = retryAfter(unreadWindows, userId(c), UNREAD_POLLS_PER_MINUTE);
    if (wait) return rateLimited(c, wait);
    return unreadCounts(userId(c));
  }));
  // The key picker (Settings → API keys → chosen channels): only channels you are a member of (D1501).
  router.get("/api/messages/key-resources", handle((c) => ({
    resources: [
      ...memberChannelsForPicker(userId(c)).map((row) => ({ kind: "channel", id: row.id, name: row.name, writable: true })),
      // A key reaches a DM only when it names it (D1537); the picker offers your own DMs by their people.
      ...memberDmsForPicker(userId(c)).map((row) => ({ kind: "channel", id: row.id, name: row.name, writable: true }))
    ]
  })));

  // DMs and group DMs (D1537).
  router.post("/api/messages/dms", handle(async (c) => {
    const body = await parseJson(c.req.raw, z.object({ userIds: z.array(z.string().uuid()).max(MESSAGE_LIMITS.addAtOnce) }).strict());
    const { channel, created } = openDm(userId(c), body.userIds);
    return c.json({ channel, created }, created ? 201 : 200);
  }));
  router.get("/api/messages/dm-candidates", handle((c) => {
    const wait = mentionLookupRetryAfter(userId(c));
    if (wait) return rateLimited(c, wait);
    return dmCandidates(userId(c), c.req.query("q") ?? "");
  }));
  // Threads you follow and messages that mention you (D1540).
  router.get("/api/messages/threads", handle((c) => followedThreads(userId(c), c.req.query("cursor") || null)));
  router.get("/api/messages/mentions", handle((c) => mentionsOf(userId(c), c.req.query("cursor") || null)));
  // Message search (D1541): 20 searches per 10 seconds per person (T775).
  router.get("/api/messages/search", handle((c) => {
    const wait = searchRetryAfter(userId(c));
    if (wait) return rateLimited(c, wait);
    return searchMessages(userId(c), {
      q: c.req.query("q") ?? "", channel: c.req.query("channel") || null, from: c.req.query("from") || null, cursor: c.req.query("cursor") || null,
      limit: seqParam(c.req.query("limit"))
    });
  }));

  router.get("/api/messages/channels", handle((c) => browseChannels(userId(c), { q: c.req.query("q") ?? "", cursor: c.req.query("cursor") ?? null })));
  router.post("/api/messages/channels", handle(async (c) => {
    const body = await parseJson(c.req.raw, channelSchema);
    return { channel: createChannel(userId(c), body) };
  }, 201));
  router.get("/api/messages/channels/:ref", handle((c) => ({ channel: readChannel(ref(c), userId(c)) })));
  router.patch("/api/messages/channels/:ref", handle(async (c) => {
    const body = await parseJson(c.req.raw, channelPatchSchema);
    return { channel: updateChannel(ref(c), userId(c), body) };
  }));
  router.get("/api/messages/channels/:ref/members", handle((c) => listMembers(ref(c), userId(c))));
  router.get("/api/messages/channels/:ref/mentionable", handle((c) => {
    const wait = mentionLookupRetryAfter(userId(c));
    if (wait) return rateLimited(c, wait);
    return mentionable(ref(c), userId(c), c.req.query("q") ?? "");
  }));
  router.post("/api/messages/channels/:ref/hide", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return hideConversation(ref(c), userId(c));
  }));
  router.get("/api/messages/channels/:ref/addable", handle((c) => addableUsers(ref(c), userId(c), c.req.query("q") ?? "")));
  router.post("/api/messages/channels/:ref/members", handle(async (c) => {
    const body = await parseJson(c.req.raw, z.object({ userIds: z.array(z.string().uuid()).min(1).max(MESSAGE_LIMITS.addAtOnce) }).strict());
    return addMembers(ref(c), userId(c), body.userIds);
  }));
  router.patch("/api/messages/channels/:ref/members/:userId", handle(async (c) => {
    const body = await parseJson(c.req.raw, z.object({ role: z.enum(MEMBER_ROLES) }).strict());
    return setMemberRole(ref(c), userId(c), c.req.param("userId") ?? "", body.role);
  }));
  router.delete("/api/messages/channels/:ref/members/:userId", handle((c) => removeMember(ref(c), userId(c), c.req.param("userId") ?? "")));
  router.post("/api/messages/channels/:ref/join", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return { channel: joinChannel(ref(c), userId(c)) };
  }));
  router.post("/api/messages/channels/:ref/leave", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return leaveChannel(ref(c), userId(c));
  }));

  router.get("/api/messages/channels/:ref/messages", handle((c) => timeline(ref(c), userId(c), {
    before: seqParam(c.req.query("before")), after: seqParam(c.req.query("after")), around: seqParam(c.req.query("around")),
    limit: seqParam(c.req.query("limit"))
  })));
  router.post("/api/messages/channels/:ref/messages", handle(async (c) => {
    const body = await parseJson(c.req.raw, postSchema);
    const wait = retryAfter(postWindows, userId(c));
    if (wait) return rateLimited(c, wait);
    const result = postMessage({ userId: userId(c) }, ref(c), body);
    return c.json(result, result.duplicate ? 200 : 201);
  }));
  router.post("/api/messages/channels/:ref/read", handle(async (c) => {
    const body = await parseJson(c.req.raw, seqSchema);
    return markRead(ref(c), userId(c), body.seq);
  }));
  router.post("/api/messages/channels/:ref/unread", handle(async (c) => {
    const body = await parseJson(c.req.raw, seqSchema);
    return markUnread(ref(c), userId(c), body.seq);
  }));

  router.get("/api/messages/messages/:id", handle((c) => readMessage(c.req.param("id") ?? "", userId(c))));
  router.get("/api/messages/messages/:id/thread", handle((c) => thread(c.req.param("id") ?? "", userId(c), { after: seqParam(c.req.query("after")), limit: seqParam(c.req.query("limit")) })));
  router.patch("/api/messages/messages/:id", handle(async (c) => {
    const body = await parseJson(c.req.raw, editSchema);
    const wait = retryAfter(editWindows, userId(c));
    if (wait) return rateLimited(c, wait);
    return editMessage(userId(c), c.req.param("id") ?? "", body);
  }));
  router.delete("/api/messages/messages/:id", handle((c) => deleteMessage(userId(c), c.req.param("id") ?? "")));
  router.put("/api/messages/messages/:id/follow", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return setFollow(c.req.param("id") ?? "", userId(c), true);
  }));
  router.delete("/api/messages/messages/:id/follow", handle((c) => setFollow(c.req.param("id") ?? "", userId(c), false)));
  router.post("/api/messages/messages/:id/thread/read", handle(async (c) => {
    const body = await parseJson(c.req.raw, seqSchema);
    return markThreadRead(c.req.param("id") ?? "", userId(c), body.seq);
  }));
}
