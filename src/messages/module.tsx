import { lazy } from "react";
import { Hash, Lock, MessageSquareText } from "lucide-react";
import { WORKSPACE_MODULE_LABELS } from "../../shared/workspaceModules";
import type { SearchRendererDef, WorkspaceClientModule } from "../workspaceModules/types";
import { formatMessagesPath, formatSearchQuery, parseMessagesRoute } from "./routeModel";
import { plainMentions } from "../ui/mentions/mentionTokensModel";
import { useMessagesSidebarBadge } from "./sidebarBadge";

const CHANNELS_RENDERER: SearchRendererDef = {
  scope: "channels", label: "Channels", icon: Hash,
  // D1562: a private channel's row shows the lock (the server marks it `private: true`).
  row: (result) => ({ key: String(result.id), title: String(result.title), meta: typeof result.snippet === "string" && result.snippet ? result.snippet : result.private === true ? "Private channel" : "Channel", href: String(result.href), ...(result.private === true ? { icon: Lock } : {}) })
};

/**
 * Messages (lane MESSAGES, docs/plan/MESSAGES.md, D1500–D1522): public and private channels, threads,
 * reactions, and agents' cards. One sidebar row with the `Hash` icon (D1516; Chat keeps
 * `MessagesSquare`); the channels are the module's own column and a ⌘K group. Routes (D1515):
 * `/messages`, `/messages/<name>-<shortId>`, `…/t/<messageId>` (a thread), `…/m/<messageId>` (a
 * permalink).
 */
export const module: WorkspaceClientModule = {
  id: "messages",
  segment: WORKSPACE_MODULE_LABELS.messages.path.slice(1),
  label: WORKSPACE_MODULE_LABELS.messages.label,
  icon: Hash,
  description: WORKSPACE_MODULE_LABELS.messages.description,
  ready: true,
  launcher: true,
  app: lazy(() => import("./MessagesApp")),
  // D1536: a dot for unread channels, a yellow count for mentions (live inside Messages, polled elsewhere).
  sidebarBadge: useMessagesSidebarBadge,
  parseRoute: (segments, search) => parseMessagesRoute(segments, search),
  formatRoute: (route) => formatMessagesPath(route.path, route.search),
  searchRenderer: CHANNELS_RENDERER,
  // D1541: message hits are a second group, under Channels, with "See all results" (the search page).
  searchRenderers: [CHANNELS_RENDERER, {
    scope: "messages", label: "Messages", icon: MessageSquareText,
    row: (result) => ({ key: String(result.id), title: String(result.title), meta: typeof result.snippet === "string" && result.snippet ? plainMentions(result.snippet, null) : undefined, href: String(result.href) }),
    seeAll: { label: "See all message results", href: (query) => `/messages/search${formatSearchQuery({ q: query })}` }
  }],
  // D1539: Settings → Notifications (and the mail category "Messages").
  notificationTopics: [
    { id: "messages.mention", label: "Mentions", description: "When someone @mentions you, or uses @channel in a conversation you are in" },
    { id: "messages.dm", label: "Direct messages", description: "Each new message in a direct message or a group conversation you are in" },
    { id: "messages.thread", label: "Thread replies", description: "A reply in a thread you follow" },
    { id: "messages.message", label: "New messages in channels", description: "Each new message in a channel you set to “All new messages” (from its bell menu)" }
  ],
  shortcuts: [
    { keys: "Alt+↑ / Alt+↓", label: "Previous or next conversation" },
    { keys: "Alt+Shift+↑ / Alt+Shift+↓", label: "Previous or next unread conversation" },
    { keys: "Enter / Shift+Enter", label: "Send, or a new line" },
    { keys: "↑", label: "Edit your last message, in an empty message box" },
    { keys: "@ / :", label: "Mention someone, or pick an emoji, as you type" },
    { keys: "/ or Ctrl+Shift+F", label: "Search messages (⌘+Shift+F on a Mac)" },
    { keys: "Esc", label: "Close the picker, the edit, or the thread" },
    { keys: "Ctrl+B / I / Shift+X / Shift+C", label: "Bold, italic, strikethrough, code (⌘ on a Mac)" },
    { keys: "Ctrl+Shift+7 / 8 / 9", label: "Numbered list, bulleted list, quote" },
    { keys: "Ctrl+K", label: "Link the selected text (with nothing selected: search)" }
  ]
};
