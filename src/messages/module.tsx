import { lazy } from "react";
import { Hash } from "lucide-react";
import { WORKSPACE_MODULE_LABELS } from "../../shared/workspaceModules";
import type { WorkspaceClientModule } from "../workspaceModules/types";
import { formatMessagesPath, parseMessagesSegments } from "./routeModel";
import { useMessagesSidebarBadge } from "./sidebarBadge";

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
  parseRoute: (segments) => ({ path: parseMessagesSegments(segments) }),
  formatRoute: (route) => formatMessagesPath(route.path),
  searchRenderer: {
    scope: "channels", label: "Channels", icon: Hash,
    row: (result) => ({ key: String(result.id), title: String(result.title), meta: typeof result.snippet === "string" && result.snippet ? result.snippet : "Channel", href: String(result.href) })
  },
  shortcuts: [
    { keys: "Alt+↑ / Alt+↓", label: "Previous or next channel" },
    { keys: "Alt+Shift+↑ / Alt+Shift+↓", label: "Previous or next unread channel" },
    { keys: "Enter / Shift+Enter", label: "Send, or a new line" },
    { keys: "↑", label: "Edit your last message, in an empty message box" },
    { keys: "Esc", label: "Close the picker, the edit, or the thread" }
  ]
};
