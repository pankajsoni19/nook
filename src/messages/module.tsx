import { Hash } from "lucide-react";
import { WORKSPACE_MODULE_LABELS } from "../../shared/workspaceModules";
import type { WorkspaceClientModule } from "../workspaceModules/types";

/**
 * Messages (lane MESSAGES, docs/plan/MESSAGES.md). A stub while the server lands (wave MSG-A): hidden
 * everywhere until the UI worker fills it in and sets `ready: true` (D1516: one sidebar row, icon `Hash`;
 * Chat keeps `MessagesSquare`).
 */
export const module: WorkspaceClientModule = {
  id: "messages",
  segment: WORKSPACE_MODULE_LABELS.messages.path.slice(1),
  label: WORKSPACE_MODULE_LABELS.messages.label,
  icon: Hash,
  description: WORKSPACE_MODULE_LABELS.messages.description,
  ready: false,
  app: null
};
