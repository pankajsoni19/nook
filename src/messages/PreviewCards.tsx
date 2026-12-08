import type { MouseEvent } from "react";
import {
  Building2, Calendar, CalendarCheck, CalendarDays, CalendarPlus, ChartColumn, ClipboardList, Clock, Contact, File, FileText, FolderClock, Gauge, Handshake, Hash, Link2, Lock, Megaphone,
  MessageCircle, MessageCircleQuestion, MessageSquare, MessageSquareText, MessagesSquare, PenTool, Rows3, SquareCheck, SquareKanban, Table2, Target, Timer,
  type LucideIcon
} from "lucide-react";
import type { MessagePreview } from "../../shared/messages";
import "./previewCards.css";

/**
 * MSG-E (D1587): compact cards for a message's links to things inside Nook, as the server resolved them
 * for this reader (there on first paint or not at all). Each card is ONE link that opens the item in
 * the app; its texts are React text. The caller passes only previews whose href is a relative app path
 * (`safePreviews`), and reserves their exact height while this code loads (every card is the same height).
 * Its icons are the work kinds' (shared/workRefs WORK_KIND_ICONS names), drawn from its own small map so
 * this chunk shares nothing with the app's entry chunk (importing the shared icon table split it).
 */

/** shared/workRefs WORK_KIND_LABELS (kept equal by a parity test; strings only, so the chunk stays separate), and Messages' own. */
export const KIND_LABELS: Record<string, string> = {
  card: "Card", board: "Board", sprint: "Sprint", note: "Note", document: "File", whiteboard: "Whiteboard", event: "Event", calendar: "Calendar",
  collection: "Collection", row: "Row", report: "Report", form: "Form", response: "Response", time_entry: "Time entry", time_project: "Time project",
  goal: "Goal", key_result: "Key result", checkin: "Standup", checkin_round: "Standup round", contact: "Contact", company: "Company", deal: "Deal",
  booking: "Booking", booking_type: "Booking type", townhall_session: "Townhall", townhall_question: "Question",
  channel: "Channel", message: "Message"
};
/** "Note", "Task", "Channel"…; a workspace module's kind as its own word ("goal" → "Goal"). */
export const kindLabel = (kind: string) => KIND_LABELS[kind] ?? (kind ? kind.replace(/[_-]+/g, " ").replace(/^./, (first) => first.toUpperCase()) : "Link");

/** Every icon name the work kinds use (shared/workRefs WORK_KIND_ICONS) and Messages' own; an unknown name falls back to the generic link. */
export const ICONS: Record<string, LucideIcon> = {
  hash: Hash, lock: Lock, "message-square": MessageSquare, "messages-square": MessagesSquare, "square-check": SquareCheck, "kanban-square": SquareKanban, timer: Timer,
  "file-text": FileText, file: File, "pen-tool": PenTool, "calendar-days": CalendarDays, "table-2": Table2, "rows-3": Rows3, "chart-column": ChartColumn,
  "clipboard-list": ClipboardList, target: Target, contact: Contact, handshake: Handshake, calendar: Calendar, "message-square-text": MessageSquareText, clock: Clock,
  "folder-clock": FolderClock, gauge: Gauge, "message-circle": MessageCircle, "building-2": Building2, "calendar-check": CalendarCheck, "calendar-plus": CalendarPlus,
  megaphone: Megaphone, "message-circle-question": MessageCircleQuestion
};
/** shared/workRefs WORK_KIND_ICONS (kept equal by a parity test), and Messages' own kinds. */
export const KIND_ICONS: Record<string, string> = {
  card: "square-check", board: "kanban-square", sprint: "timer", note: "file-text", document: "file", whiteboard: "pen-tool", event: "calendar-days",
  calendar: "calendar", collection: "table-2", row: "rows-3", report: "chart-column", form: "clipboard-list", response: "message-square-text",
  time_entry: "clock", time_project: "folder-clock", goal: "target", key_result: "gauge", checkin: "message-circle", checkin_round: "messages-square",
  contact: "contact", company: "building-2", deal: "handshake", booking: "calendar-check", booking_type: "calendar-plus", townhall_session: "megaphone",
  townhall_question: "message-circle-question",
  channel: "hash", message: "message-square"
};
/** The preview's icon by name, else its kind's, else a link (an unknown name never draws anything else). */
export const iconOf = (preview: Pick<MessagePreview, "icon" | "kind">): LucideIcon => (preview.icon && ICONS[preview.icon]) || ICONS[KIND_ICONS[preview.kind] ?? ""] || Link2;

export function PreviewCards({ previews, onOpen }: { previews: readonly MessagePreview[]; onOpen?: (path: string) => void }) {
  return <div className="msg-previews">
    {previews.map((preview, index) => {
      const Icon = iconOf(preview);
      const open = (event: MouseEvent<HTMLAnchorElement>) => {
        // A new tab or window (modifier keys, middle button) is the browser's; a plain click stays in the app.
        if (!onOpen || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen(preview.href);
      };
      return <a key={`${preview.href}:${index}`} className="msg-preview" href={preview.href} onClick={open}>
        <span className="msg-preview-icon" aria-hidden="true"><Icon /></span>
        <span className="msg-preview-text">
          <span className="msg-preview-line"><span className="msg-preview-kind">{kindLabel(preview.kind)}</span><span className="msg-preview-title">{preview.title}</span></span>
          {preview.subtitle && <span className="msg-preview-sub">{preview.subtitle}</span>}
        </span>
      </a>;
    })}
  </div>;
}
