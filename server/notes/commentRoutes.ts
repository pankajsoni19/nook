import type { Context, Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { parseJson, uuid } from "../validation";
import { CommentError } from "../activity/comments";
import { ITEM_COMMENT_FILES_MAX, ITEM_COMMENT_MAX } from "../../shared/itemActivity";
import { getNoteThread, listNoteThreads, markNoteCommentsRead, noteCommentSummary, replyToNoteThread, setNoteThreadResolved, startNoteThread } from "./comments";

/**
 * Note comment threads over HTTP (docs/plan/NOTE_COMMENTS.md §5): under the session cookie with the
 * usual CSRF and JSON rules. Editing, deleting (Undo), reactions, and files use the generic item
 * comment routes (`/api/items/note/:id/comments/:cid`, `/api/reactions…`, `?attachTo=item_comment`).
 * A malformed id is the same 404 as a missing note or thread (D1438).
 */

const NOT_FOUND = { error: "Not found", code: "NOT_FOUND" } as const;

function respond(c: Context<AppEnv>, error: unknown) {
  if (error instanceof CommentError) return c.json({ error: error.message, code: error.code }, error.status);
  throw error;
}

const idOf = (value: string | undefined) => uuid.safeParse(value?.toLowerCase()).data ?? null;

const writeFields = {
  body: z.string().max(ITEM_COMMENT_MAX).optional(),
  attachmentIds: z.array(z.string().uuid()).max(ITEM_COMMENT_FILES_MAX).optional(),
  confirmed: z.boolean().optional()
};
// A longer quote keeps its first 1000 characters and the context its nearest 64 (shared/noteAnchors.ts).
const anchorSchema = z.object({ quote: z.string().min(1).max(ITEM_COMMENT_MAX), prefix: z.string().max(1000).optional(), suffix: z.string().max(1000).optional() }).strict();
const startSchema = z.object({ ...writeFields, anchor: anchorSchema.nullish() }).strict();
const replySchema = z.object(writeFields).strict();
const resolveSchema = z.object({ resolved: z.boolean() }).strict();

export function registerNoteCommentRoutes(app: Hono<AppEnv>) {
  app.get("/api/notes/:id/comment-threads", (c) => {
    const noteId = idOf(c.req.param("id"));
    if (!noteId) return c.json(NOT_FOUND, 404);
    try {
      return c.json(listNoteThreads(noteId, c.get("user").id));
    } catch (error) {
      return respond(c, error);
    }
  });
  app.get("/api/notes/:id/comment-threads/summary", (c) => {
    const noteId = idOf(c.req.param("id"));
    if (!noteId) return c.json(NOT_FOUND, 404);
    try {
      return c.json(noteCommentSummary(noteId, c.get("user").id));
    } catch (error) {
      return respond(c, error);
    }
  });
  app.get("/api/notes/:id/comment-threads/:threadId", (c) => {
    const noteId = idOf(c.req.param("id"));
    const threadId = idOf(c.req.param("threadId"));
    if (!noteId || !threadId) return c.json(NOT_FOUND, 404);
    try {
      return c.json({ thread: getNoteThread(noteId, threadId, c.get("user").id) });
    } catch (error) {
      return respond(c, error);
    }
  });
  app.post("/api/notes/:id/comment-threads/read", (c) => {
    const noteId = idOf(c.req.param("id"));
    if (!noteId) return c.json(NOT_FOUND, 404);
    try {
      return c.json(markNoteCommentsRead(noteId, c.get("user").id));
    } catch (error) {
      return respond(c, error);
    }
  });
  app.post("/api/notes/:id/comment-threads", async (c) => {
    const noteId = idOf(c.req.param("id"));
    if (!noteId) return c.json(NOT_FOUND, 404);
    const body = await parseJson(c.req.raw, startSchema);
    try {
      return c.json({ thread: startNoteThread(noteId, c.get("user").id, { body: body.body ?? null, attachmentIds: body.attachmentIds, confirmed: body.confirmed, anchor: body.anchor ?? null }) }, 201);
    } catch (error) {
      return respond(c, error);
    }
  });
  app.post("/api/notes/:id/comment-threads/:threadId/replies", async (c) => {
    const noteId = idOf(c.req.param("id"));
    const threadId = idOf(c.req.param("threadId"));
    if (!noteId || !threadId) return c.json(NOT_FOUND, 404);
    const body = await parseJson(c.req.raw, replySchema);
    try {
      return c.json({ thread: replyToNoteThread(noteId, threadId, c.get("user").id, { body: body.body ?? null, attachmentIds: body.attachmentIds, confirmed: body.confirmed }) }, 201);
    } catch (error) {
      return respond(c, error);
    }
  });
  app.patch("/api/notes/:id/comment-threads/:threadId", async (c) => {
    const noteId = idOf(c.req.param("id"));
    const threadId = idOf(c.req.param("threadId"));
    if (!noteId || !threadId) return c.json(NOT_FOUND, 404);
    const body = await parseJson(c.req.raw, resolveSchema);
    try {
      return c.json({ thread: setNoteThreadResolved(noteId, threadId, c.get("user").id, body.resolved) });
    } catch (error) {
      return respond(c, error);
    }
  });
}
