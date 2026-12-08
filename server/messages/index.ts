import { registerWorkspaceModule } from "../workspaceModules";
import { db } from "../db";
import { registerReactionTarget } from "../reactions/targets";
import { hitFilesLine, hitPlace, MESSAGE_LIMITS, messagesPath } from "../../shared/messages";
import { channelLevel, channelRow, isUuid, levelAtLeast, readableChannelSql, type ChannelRow } from "./access";
import { registerMessagesRoutes, MESSAGES_READ_ONLY_WRITES } from "./routes";
import { messagesMcpTools, MESSAGES_AGENT_TOOLS } from "./mcp";
import { messageRow, reactionChanged } from "./service";
import { startEventSweeper } from "./events";
import { messagesMailTemplates } from "./notifications";
import { searchRetryAfter, searchRows } from "./search";
import { searchHits } from "./reach";
import { parseSearch, resolveOperators } from "./operators";
import { channelBinProvider } from "./bin";
// The `message` attachment host's access rules (D1553): registered with the host registry on load.
import "./files";
// Outgoing webhooks' outbox (D1575): hooks every write's events on load.
import "./outgoing";
import { incomingHook } from "./webhooks";
import { startWebhookDispatcher } from "./webhookDispatch";
// MSG-E (D1581–D1586): agents in conversations (the switch listener registers on load; the restart sweep).
import { startAgentReplySweeper } from "./agentRuns";

/**
 * Messages: the module entry (docs/plan/MESSAGES.md, D1500–D1522). Channels keep their own membership
 * (no access container, D1501); everything the module adds to the shared registries is here: routes,
 * MCP tools and their chat-agent classification, the `channel` and `message` key anchors, the
 * `message` reaction target, the `channels` search scope (names and topics only; message search is
 * MSG-B), and the read-only writes (viewers and guests post where they are members, D1508).
 * Migration 172 (173–189 reserved), threats T760–T771.
 *
 * MSG-B (docs/plan/MESSAGES.md §7, D1537–D1542): the `message` target takes any catalog emoji (at most
 * 20 per message), the `messages.unread` mail template, and the `messages` search scope (message text,
 * with the access predicate inside the FTS query, T775). Migrations 173–174, threats T772–T778.
 *
 * MSG-D (docs/plan/MESSAGES.md §9, D1569–D1576): card buttons and `update_message` (cards.ts), the feed
 * held open (keyFeed.ts), bots in DMs, incoming webhooks (a public route, slackPayload.ts) and outgoing
 * webhooks (outgoing.ts, webhookDispatch.ts) behind two admin switches. Migration 176, threats T787–T797.
 */

const channelOf = (message: { channel_id: string }) => db.query("SELECT * FROM channels WHERE id = ?").get(message.channel_id) as ChannelRow | null;

registerReactionTarget({
  kind: "message",
  // A live message (not a tombstone) in a channel the person can read now.
  readable: (targetId, userId) => {
    const message = messageRow(targetId);
    if (!message || message.deleted_at !== null) return null;
    return channelLevel(channelOf(message), userId) !== "none" ? { lockKey: `channel:${message.channel_id}` } : null;
  },
  // Members react, whatever their team role (D1508): the write gate lets viewers and guests through for this kind only.
  writable: (targetId, userId) => {
    const message = messageRow(targetId);
    return message !== null && levelAtLeast(channelLevel(channelOf(message), userId), "post");
  },
  // An archived conversation takes no reactions (D1556, T782).
  refusal: (targetId) => {
    const message = messageRow(targetId);
    const channel = message ? channelOf(message) : null;
    return channel && channel.archived_at !== null ? { code: "CHANNEL_ARCHIVED", message: "This conversation is archived; unarchive it to make changes" } : null;
  },
  changed: (targetId, userId) => reactionChanged(targetId, userId),
  // Any emoji of the shared catalog, at most 20 different ones per message (D1542, T777).
  emojiSet: "full",
  maxDistinct: MESSAGE_LIMITS.reactionsPerMessage
});

registerWorkspaceModule({
  id: "messages",
  routes: registerMessagesRoutes,
  // MSG-D (D1574): the incoming webhook URL, a public route (no session; one uniform 404).
  publicRoutes: (router) => { router.post("/api/public/messages/hooks/:token", incomingHook); },
  readOnlyWrites: MESSAGES_READ_ONLY_WRITES,
  itemKinds: [
    { kind: "channel", anchors: (id) => { const row = channelRow(id); return row ? [{ kind: "channel", id: row.id }] : null; } },
    { kind: "message", anchors: (id) => { const row = isUuid(id) ? messageRow(id) : null; return row ? [{ kind: "channel", id: row.channel_id }] : null; } }
  ],
  mcpTools: messagesMcpTools,
  // Channels in the Bin (D1556): their owners list, restore and purge them.
  binProviders: [{ type: "channel", provider: channelBinProvider }],
  mailTemplates: messagesMailTemplates,
  agentTools: MESSAGES_AGENT_TOOLS,
  searchScopes: [{
    scope: "channels", label: "Channels", module: "messages", roles: ["admin", "member", "viewer", "guest"],
    search: ({ userId, q, limit }) => {
      const text = q.trim().toLowerCase().slice(0, 200);
      const rows = db.query(`SELECT c.id, c.short_id, c.name, c.kind, c.topic, c.updated_at FROM channels c WHERE ${readableChannelSql("c")} AND c.name IS NOT NULL
        AND (instr(c.name, $q) > 0 OR instr(lower(c.topic), $q) > 0) ORDER BY instr(c.name, $q) = 1 DESC, c.name LIMIT $limit`)
        .all({ userId, q: text, limit: limit + 1 }) as Array<{ id: string; short_id: string; name: string; kind: string; topic: string; updated_at: string }>;
      return {
        // `private: true` lets the palette draw a lock (D1562).
        results: rows.slice(0, limit).map((row) => ({
          kind: "channel" as const, id: row.id, title: `#${row.name}`, ...(row.topic ? { snippet: row.topic } : {}), href: messagesPath(row.name, row.short_id), updatedAt: row.updated_at,
          ...(row.kind === "private" ? { private: true } : {})
        })),
        truncated: rows.length > limit
      };
    }
  }, {
    // Message text (D1541): what the person can read, newest first; results open the message.
    scope: "messages", label: "Messages", module: "messages", roles: ["admin", "member", "viewer", "guest"],
    search: ({ userId, q, limit }) => {
      // The person's search budget (T775) covers ⌘K too: over it, an empty section rather than an error.
      if (searchRetryAfter(userId)) return { results: [], truncated: true };
      // Operators work here too (D1560).
      const parsed = parseSearch(q.slice(0, 200));
      const { rows, hasMore } = searchRows({ userId, q: parsed.words, limit: Math.min(limit, MESSAGE_LIMITS.searchMax), operators: parsed.any ? resolveOperators(userId, parsed) : undefined });
      const hits = searchHits(rows, userId);
      return {
        results: hits.map((hit) => {
          const author = hit.message.author?.name ?? "Someone";
          const where = hitPlace(author, hit.channel);
          return {
          kind: "message" as const, id: hit.message.id,
          title: `${author} ${where.joiner} ${where.place}`,
          // A file-only message: its files stand in for the words (review C B4).
          snippet: hit.snippet || hitFilesLine(hit.files), href: hit.message.href, updatedAt: hit.message.editedAt ?? hit.message.createdAt
          };
        }),
        truncated: hasMore
      };
    }
  }]
});

startEventSweeper();
startWebhookDispatcher();
startAgentReplySweeper();
