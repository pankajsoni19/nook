import * as z from "zod/v4";
import { withAuditContext } from "../db";
import { config } from "../config";
import { notePath } from "../friendlyPaths";
import { defineTool, McpToolError, type McpKeyContext, type McpToolSpec } from "../mcpToolKit";
import { CommentError } from "../activity/comments";
import { getNoteThread, listNoteThreads, replyToNoteThread, setNoteThreadResolved, startNoteThread } from "./comments";
import { ANCHOR_QUOTE_MAX } from "../../shared/noteAnchors";
import { ITEM_COMMENT_MAX, type ItemComment } from "../../shared/itemActivity";
import { noteThreadHref, type NoteCommentThread } from "../../shared/noteComments";

/**
 * Threaded comments on notes over MCP and REST v1 (docs/plan/NOTE_COMMENTS.md §7, D1443, T750): list
 * a note's threads, read one, start a thread or reply, and resolve or reopen. No edit and no delete.
 *
 * Every tool names its note (`noteId`, item access), so a key limited to chosen notes or folders gets
 * NOT_FOUND for any other note, the same answer as a missing, binned, or unreadable note and as a thread
 * of another note (D1438). The service (server/notes/comments.ts) computes the person's level again on
 * every call; writes run as the key's owner inside `{via: "mcp", keyId}` (REST calls add `via: "rest"`),
 * so the audit rows `addComment` and `setNoteThreadResolved` write carry the key. A comment's files are a
 * count only, as `list_item_comments` gives them (D1363): no file name or id reaches a key.
 */

const uuid = z.string().uuid();
const viaKey = <T>(key: McpKeyContext, operation: () => T) => withAuditContext({ via: "mcp", keyId: key.keyId }, operation);

const commentForKey = ({ attachments, ...comment }: ItemComment) => ({ ...comment, fileCount: attachments.length });

/** A thread as a key sees it: its quote, state, counts, comments (files as a count), and its in-app link. */
function threadForKey(thread: NoteCommentThread) {
  const { root, replies, ...rest } = thread;
  return {
    ...rest,
    replyCount: replies.length,
    url: `${config.appOrigin}${noteThreadHref(notePath(thread.noteId), thread.id)}`,
    root: commentForKey(root),
    replies: replies.map(commentForKey)
  };
}

/** The service's errors in the MCP vocabulary: one NOT_FOUND (D1438), READ_ONLY for a reader who may not write. */
function mapCommentError(error: unknown): never {
  if (error instanceof CommentError) {
    if (error.status === 404) throw new McpToolError("NOT_FOUND", "Note or thread not found");
    if (error.status === 403) throw new McpToolError("READ_ONLY", error.message, { reason: error.code });
    throw new McpToolError("INVALID", error.message, { reason: error.code });
  }
  throw error;
}

const run = async <T>(operation: () => T | Promise<T>): Promise<T> => {
  try {
    return await operation();
  } catch (error) {
    return mapCommentError(error);
  }
};

/** A key never sees drafts, not even its owner's (USING, `notes:read`): anchors are shown as the published text holds them (review M2). */
const AS_KEY = { draftHidden: true } as const;

export const noteCommentTools: McpToolSpec[] = [
  defineTool({
    name: "list_note_comment_threads",
    title: "List a note's comment threads",
    description: "The comment threads on a note you can read, oldest first (the newest 500 at most; truncated: true when older ones were left out): each thread's quoted text (null for a thread on the whole note, and null with anchorHidden: true for a thread on text that is not in the published note, since drafts are never shown), whether it is resolved, its comments (Markdown; files as a count only), its reply count, and a link that opens it in Nook. status: open (default), resolved, or all. A quote that is no longer in the note's text shows as \"Original text removed\" in Nook.",
    scopes: ["notes:read"],
    access: { mode: "items", items: [{ arg: "noteId", kind: "note" }] },
    write: false,
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: z.object({
      noteId: uuid,
      status: z.enum(["open", "resolved", "all"]).optional().describe("Which threads: open (default), resolved, or all")
    }).strict(),
    handler: ({ noteId, status }, key) => run(async () => {
      const listed = await listNoteThreads(noteId.toLowerCase(), key.userId, AS_KEY);
      const wanted = status ?? "open";
      const open = listed.threads.filter((thread) => !thread.resolved).length;
      const threads = listed.threads.filter((thread) => wanted === "all" || thread.resolved === (wanted === "resolved"));
      return {
        noteId: noteId.toLowerCase(),
        counts: { open, resolved: listed.threads.length - open },
        truncated: listed.truncated,
        canComment: listed.canComment,
        canResolveAny: listed.canResolveAny,
        threads: threads.map(threadForKey)
      };
    })
  }),
  defineTool({
    name: "get_note_comment_thread",
    title: "Read a note comment thread",
    description: "One comment thread on a note you can read (from list_note_comment_threads or a Nook link's ?thread=): its quote, state, and comments, files as a count only.",
    scopes: ["notes:read"],
    access: { mode: "items", items: [{ arg: "noteId", kind: "note" }], related: ["threadId"] },
    write: false,
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: z.object({ noteId: uuid, threadId: uuid.describe("The thread's id (its first comment's id)") }).strict(),
    handler: ({ noteId, threadId }, key) => run(async () => ({ thread: threadForKey(await getNoteThread(noteId.toLowerCase(), threadId, key.userId, AS_KEY)) }))
  }),
  defineTool({
    name: "comment_on_note",
    title: "Comment on a note",
    description: "Add a Markdown comment to a note where you can comment (Can comment or Can edit). With threadId it is a reply in that thread (a resolved thread reopens); without it, a new thread, on the whole note or, with quote, on that text of the note (shown as \"Original text removed\" when the text is not in the note). threadId and quote together are INVALID. Mention a person as @[Name](user:<id>) (find_people_to_mention gives the text); they are notified if they can read the note. The note's owner and the thread's participants are notified too. Returns the thread.",
    scopes: ["notes:write-draft"],
    access: { mode: "items", items: [{ arg: "noteId", kind: "note" }], related: ["threadId"] },
    write: true,
    annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false },
    inputSchema: z.object({
      noteId: uuid,
      body: z.string().min(1).max(ITEM_COMMENT_MAX),
      threadId: uuid.optional().describe("Reply in this thread"),
      quote: z.string().min(1).max(ANCHOR_QUOTE_MAX).optional().describe("Start the thread on this text of the note")
    }).strict(),
    handler: ({ noteId, body, threadId, quote }, key) => {
      if (threadId && quote !== undefined) throw new McpToolError("INVALID", "Pass threadId to reply or quote to start a thread on some text, not both");
      const id = noteId.toLowerCase();
      return run(async () => ({
        thread: threadForKey(await viaKey(key, () => threadId
          ? replyToNoteThread(id, threadId, key.userId, { body }, AS_KEY)
          : startNoteThread(id, key.userId, { body, anchor: quote === undefined ? null : { quote } }, AS_KEY)))
      }));
    }
  }),
  defineTool({
    name: "resolve_note_comment_thread",
    title: "Resolve or reopen a note comment thread",
    description: "Resolve (resolved: true) or reopen (resolved: false) a comment thread on a note. Allowed for the thread's author, anyone who can edit the note, and its owner; nobody is notified.",
    scopes: ["notes:write-draft"],
    access: { mode: "items", items: [{ arg: "noteId", kind: "note" }], related: ["threadId"] },
    write: true,
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false },
    inputSchema: z.object({ noteId: uuid, threadId: uuid, resolved: z.boolean() }).strict(),
    handler: ({ noteId, threadId, resolved }, key) => run(async () => ({
      thread: threadForKey(await viaKey(key, () => setNoteThreadResolved(noteId.toLowerCase(), threadId, key.userId, resolved, AS_KEY)))
    }))
  })
];
