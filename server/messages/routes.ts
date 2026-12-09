import type { Context } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { parseJson } from "../validation";
import type { ModuleRouter } from "../workspaceRegistry";
import { CREATABLE_CHANNEL_KINDS, MEMBER_ROLES, MESSAGE_LIMITS, NOTIFY_LEVELS } from "../../shared/messages";
import { discardDraftUpload, FileRefusal, prepareFiles } from "./files";
import { binChannel, convertChannel, forwardMessage, listPins, setArchived, setPin, updateMembership } from "./manage";
import { suggestValues } from "./operators";
import { memberChannelsForPicker, memberDmsForPicker } from "./access";
import { mentionLookupRetryAfter } from "../people/mentions";
import { dmCandidates } from "./people";
import { searchRetryAfter } from "./search";
import { followedThreads, hideConversation, markThreadRead, mentionable, mentionsOf, openDm, resetDmCreateLimit, searchMessages, setFollow } from "./reach";
import { eventStream } from "./stream";
import { clickAction } from "./cards";
import { cancelAgentReply, decideAgentRun } from "./agentRuns";
import { fromAgentRun } from "../agents/depth";
import { adminWebhooks, channelWebhooks, createWebhook, resendDelivery, retryWebhookNow, revokeWebhook, rotateWebhook, testWebhook, updateWebhook, webhookDeliveries } from "./webhooks";
import { OUTGOING_EVENTS, WEBHOOK_DIRECTIONS } from "../../shared/messageWebhooks";
import { ACTION_ID, BLOCK_LIMITS } from "../../shared/messageBlocks";
import {
  addableUsers, addMembers, bootstrap, unreadCounts, browseChannels, createChannel, deleteMessage, editMessage, joinChannel, leaveChannel, listMembers, markRead, markUnread,
  MessagesError, notFound, postMessage, readChannel, readMessage, removeMember, requirePostable, setMemberRole, thread, timeline, updateChannel
} from "./service";

/**
 * The Messages HTTP API (docs/plan/MESSAGES.md §5.3), behind every session, CSRF, two-factor, and role
 * write guard. Viewers and guests post, edit and delete their own messages, react, mark read, and
 * leave in channels they are members of; viewers may also join public channels (registered read-only
 * writes, D1508); the service checks membership on each.
 */

type Handler = (c: Context<AppEnv>) => unknown | Promise<unknown>;

export function respondError(c: Context<AppEnv>, error: unknown) {
  if (error instanceof FileRefusal) error = new MessagesError(error.status, error.code, error.message, error.details);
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
  // Empty only with files (D1553).
  markdown: z.string().max(MESSAGE_LIMITS.body),
  threadRootId: z.string().uuid().optional(),
  broadcast: z.boolean().optional(),
  fileIds: z.array(z.string().uuid()).max(MESSAGE_LIMITS.filesPerMessage).optional(),
  // D396: a Files item outside the Attachments folder is attached only once its owner confirms.
  confirmFiles: z.boolean().optional()
}).strict();
const editSchema = z.object({
  markdown: z.string().max(MESSAGE_LIMITS.body).optional(),
  removeFileIds: z.array(z.string().uuid()).max(MESSAGE_LIMITS.filesPerMessage).optional()
}).strict().refine((value) => value.markdown !== undefined || (value.removeFileIds?.length ?? 0) > 0, "Send markdown or removeFileIds");
const forwardSchema = z.object({
  targets: z.array(z.string().min(1).max(200)).min(1).max(MESSAGE_LIMITS.forwardTargets),
  comment: z.string().max(MESSAGE_LIMITS.forwardComment).optional(),
  // D396: the forwarder's own Files items (not Attachments-folder uploads) travel only when confirmed.
  confirmFiles: z.boolean().optional()
}).strict();
const convertSchema = z.object({
  to: z.enum(["public", "private"]),
  name: z.string().min(1).max(MESSAGE_LIMITS.channelName).optional(),
  confirmName: z.string().max(MESSAGE_LIMITS.channelName).optional()
}).strict();
const membershipSchema = z.object({
  notify: z.enum([...NOTIFY_LEVELS, "default"]).optional(),
  muted: z.boolean().optional(),
  starred: z.boolean().optional()
}).strict();
// Re-authentication (as for API keys): a password (+ code), or a recent Google confirmation on this session.
const reauthFields = { password: z.string().max(1024).optional(), totpCode: z.string().max(16).optional(), recoveryCode: z.string().max(64).optional() };
const webhookCreateSchema = z.object({
  direction: z.enum(WEBHOOK_DIRECTIONS),
  name: z.string().min(1).max(MESSAGE_LIMITS.webhookName),
  allowChannelMention: z.boolean().optional(),
  url: z.string().min(1).max(2048).optional(),
  events: z.array(z.enum(OUTGOING_EVENTS)).min(1).max(OUTGOING_EVENTS.length).optional(),
  words: z.array(z.string().max(MESSAGE_LIMITS.outgoingWordLength)).max(MESSAGE_LIMITS.outgoingWords).optional(),
  ...reauthFields
}).strict();
const webhookPatchSchema = z.object({
  name: z.string().min(1).max(MESSAGE_LIMITS.webhookName).optional(),
  allowChannelMention: z.boolean().optional(),
  paused: z.boolean().optional(),
  url: z.string().min(1).max(2048).optional(),
  events: z.array(z.enum(OUTGOING_EVENTS)).min(1).max(OUTGOING_EVENTS.length).optional(),
  words: z.array(z.string().max(MESSAGE_LIMITS.outgoingWordLength)).max(MESSAGE_LIMITS.outgoingWords).optional(),
  ...reauthFields
}).strict();
const reauthSchema = z.object(reauthFields).strict();
const seqSchema = z.object({ seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) }).strict();
const empty = z.object({}).strict();
/** MSG-G (L2, T813): a thread read may say the highest activity mark the reader has rendered in it (`activity`); without it, as before. */
const threadReadSchema = z.object({ seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), activity: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional() }).strict();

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
  { method: "DELETE" as const, path: "/api/reactions/message/:targetId/:emoji", why: "remove own reaction" },
  // MSG-C (docs/plan/MESSAGES.md §8.3, §8.5, D1554, D1555, D1557): pins and forwards are posting; settings are their own.
  { method: "PUT" as const, path: "/api/messages/messages/:id/pin", why: "pin a message where they may post (D1555)" },
  { method: "DELETE" as const, path: "/api/messages/messages/:id/pin", why: "unpin a message where they may post (D1555)" },
  { method: "POST" as const, path: "/api/messages/messages/:id/forward", why: "forward a message to conversations they may post in (D1554)" },
  { method: "PATCH" as const, path: "/api/messages/channels/:ref/membership", why: "own notification level, mute and star (D1557, D1558)" },
  // MSG-D (docs/plan/MESSAGES.md §9.1, D1570): a card's button is answered by members who may post there.
  { method: "POST" as const, path: "/api/messages/messages/:id/actions", why: "click a card's button where they may post (D1570)" },
  // MSG-E (docs/plan/MESSAGES.md §10.1, D1586): stop an agent's answer they asked for (or, as a manager, any in the conversation).
  { method: "POST" as const, path: "/api/messages/messages/:id/agent/cancel", why: "stop an agent's answer they started where they may post (D1586)" },
  // MSG-F (T807): bin their own draft upload when its chip is removed (a viewer has none: always 404).
  { method: "DELETE" as const, path: "/api/messages/uploads/:id", why: "discard their own upload made for a draft (T807)" }
];

export function registerMessagesRoutes(router: ModuleRouter) {
  router.get("/api/messages/bootstrap", handle((c) => bootstrap(userId(c))));
  // MSG-F (T807): a removed chip's own draft upload goes to the Bin at once; 404 for everything else.
  router.delete("/api/messages/uploads/:id", handle(async (c) => {
    if (!(await discardDraftUpload(c.req.param("id") ?? "", userId(c)))) throw notFound();
    return { deleted: true };
  }));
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

  // Operator values for the search field (D1560): readable conversations and people you may see.
  router.get("/api/messages/search/suggest", handle((c) => {
    const wait = mentionLookupRetryAfter(userId(c));
    if (wait) return rateLimited(c, wait);
    return suggestValues(userId(c), c.req.query("q") ?? "");
  }));

  router.get("/api/messages/channels", handle((c) => browseChannels(userId(c), { q: c.req.query("q") ?? "", cursor: c.req.query("cursor") ?? null, archived: c.req.query("archived") === "1" })));
  router.post("/api/messages/channels", handle(async (c) => {
    const body = await parseJson(c.req.raw, channelSchema);
    return { channel: createChannel(userId(c), body) };
  }, 201));
  router.get("/api/messages/channels/:ref", handle((c) => ({ channel: readChannel(ref(c), userId(c)) })));
  router.patch("/api/messages/channels/:ref", handle(async (c) => {
    const body = await parseJson(c.req.raw, channelPatchSchema);
    return { channel: updateChannel(ref(c), userId(c), body) };
  }));
  // Delete to the Bin (owners, D1556); archive and unarchive (managers); convert (D1559); your own settings (D1557, D1558).
  router.delete("/api/messages/channels/:ref", handle((c) => binChannel(ref(c), userId(c))));
  router.post("/api/messages/channels/:ref/archive", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return { channel: setArchived(ref(c), userId(c), true) };
  }));
  router.post("/api/messages/channels/:ref/unarchive", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return { channel: setArchived(ref(c), userId(c), false) };
  }));
  router.post("/api/messages/channels/:ref/convert", handle(async (c) => {
    const body = await parseJson(c.req.raw, convertSchema);
    return convertChannel(ref(c), userId(c), body);
  }));
  router.patch("/api/messages/channels/:ref/membership", handle(async (c) => {
    const body = await parseJson(c.req.raw, membershipSchema);
    return updateMembership(ref(c), userId(c), body);
  }));
  router.get("/api/messages/channels/:ref/pins", handle((c) => listPins(ref(c), userId(c))));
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
    const actor = { userId: userId(c) };
    const { fileIds, confirmFiles, ...rest } = body;
    // Files are read (their dimensions) only for a conversation the person may post in (D1553).
    const files = fileIds?.length ? (requirePostable(actor, ref(c)), await prepareFiles(actor.userId, fileIds, { confirmed: confirmFiles })) : [];
    // MSG-E (D1585): a message a person typed here may start an agent run; never one sent from inside a run.
    const result = postMessage(actor, ref(c), { ...rest, files, ...(fromAgentRun(c.req.raw) ? {} : { agentDecision: decideAgentRun }) });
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
  router.put("/api/messages/messages/:id/pin", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return setPin(c.req.param("id") ?? "", userId(c), true);
  }));
  router.delete("/api/messages/messages/:id/pin", handle((c) => setPin(c.req.param("id") ?? "", userId(c), false)));
  // Forward (D1554): one post per target, charged to the same per-minute limit as posts.
  router.post("/api/messages/messages/:id/forward", handle(async (c) => {
    const body = await parseJson(c.req.raw, forwardSchema);
    for (let index = 0; index < new Set(body.targets).size; index += 1) {
      const wait = retryAfter(postWindows, userId(c));
      if (wait) return rateLimited(c, wait);
    }
    return c.json(forwardMessage({ userId: userId(c) }, c.req.param("id") ?? "", body), 201);
  }));
  // A card's button (D1570): the server reads the value from the stored card; the event goes to the card's author only.
  router.post("/api/messages/messages/:id/actions", handle(async (c) => {
    const body = await parseJson(c.req.raw, z.object({ actionId: z.string().min(1).max(BLOCK_LIMITS.actionId).regex(ACTION_ID) }).strict());
    return clickAction(userId(c), c.req.param("id") ?? "", body.actionId);
  }));
  // MSG-E (D1586): Cancel an agent's answer under way: the person who asked, or the conversation's managers.
  router.post("/api/messages/messages/:id/agent/cancel", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return cancelAgentReply(c.req.param("id") ?? "", userId(c));
  }));
  // Webhooks (D1574–D1576): channel managers; creating, rotating, revoking (and a new outgoing URL) re-authenticate.
  router.get("/api/messages/channels/:ref/webhooks", handle((c) => channelWebhooks(ref(c), userId(c))));
  router.post("/api/messages/channels/:ref/webhooks", handle(async (c) => {
    const body = await parseJson(c.req.raw, webhookCreateSchema);
    return createWebhook(ref(c), userId(c), body, c.get("sessionId"));
  }, 201));
  router.patch("/api/messages/webhooks/:id", handle(async (c) => {
    const body = await parseJson(c.req.raw, webhookPatchSchema);
    return updateWebhook(c.req.param("id") ?? "", userId(c), body, c.get("sessionId"));
  }));
  router.post("/api/messages/webhooks/:id/rotate", handle(async (c) => {
    const body = await parseJson(c.req.raw, reauthSchema);
    return rotateWebhook(c.req.param("id") ?? "", userId(c), body, c.get("sessionId"));
  }));
  router.delete("/api/messages/webhooks/:id", handle(async (c) => {
    const body = await parseJson(c.req.raw, reauthSchema);
    return revokeWebhook(c.req.param("id") ?? "", userId(c), body, c.get("sessionId"));
  }));
  router.get("/api/messages/webhooks/:id/deliveries", handle((c) => webhookDeliveries(c.req.param("id") ?? "", userId(c), c.req.query("cursor") || null)));
  router.post("/api/messages/webhooks/:id/test", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return testWebhook(c.req.param("id") ?? "", userId(c));
  }));
  // Retry now (D1577): the webhook's waiting deliveries are due at once.
  router.post("/api/messages/webhooks/:id/retry", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return retryWebhookNow(c.req.param("id") ?? "", userId(c));
  }));
  router.post("/api/messages/webhook-deliveries/:id/resend", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return resendDelivery(c.req.param("id") ?? "", userId(c));
  }));
  router.get("/api/messages/admin/webhooks", handle((c) => adminWebhooks(userId(c))));
  router.put("/api/messages/messages/:id/follow", handle(async (c) => {
    await parseJson(c.req.raw, empty);
    return setFollow(c.req.param("id") ?? "", userId(c), true);
  }));
  router.delete("/api/messages/messages/:id/follow", handle((c) => setFollow(c.req.param("id") ?? "", userId(c), false)));
  router.post("/api/messages/messages/:id/thread/read", handle(async (c) => {
    const body = await parseJson(c.req.raw, threadReadSchema);
    return markThreadRead(c.req.param("id") ?? "", userId(c), body.seq, body.activity);
  }));
}
