import { isDmKind, MESSAGE_LIMITS, type ChannelSummary, type ForwardSource } from "../../shared/messages";

/**
 * Forward (docs/plan/MESSAGES.md §8.3, D1554). Pure: the picker's targets (your conversations, at most
 * five), the refusal codes in words, and how a forward card names where it came from (a public
 * channel's name; otherwise only "a private conversation" or "a direct message").
 */

export const FORWARD_MAX = MESSAGE_LIMITS.forwardTargets;

export type ForwardTarget = { id: string; label: string; kind: ChannelSummary["kind"]; private: boolean };

/** A conversation you can post in, so a forward can go there (review C): one of yours, not archived. */
export const canForwardTo = (channel: Pick<ChannelSummary, "archivedAt" | "role"> & { kind: ChannelSummary["kind"] }) => !channel.archivedAt && (channel.role !== null || isDmKind(channel.kind));

/** Whether a message can be forwarded anywhere at all (else Forward is not offered). */
export const anyForwardTarget = (channels: readonly ChannelSummary[]) => channels.some(canForwardTo);

/** Your conversations you can post in as forward targets: channels by name, then DMs by their people; filtered by a query. */
export function forwardTargets(channels: readonly ChannelSummary[], title: (channel: ChannelSummary) => string, query = ""): ForwardTarget[] {
  const needle = query.trim().toLowerCase().replace(/^[#@]/, "");
  const all = channels.filter(canForwardTo).map((channel) => ({ id: channel.id, label: isDmKind(channel.kind) ? title(channel) : `#${channel.name}`, kind: channel.kind, private: channel.kind === "private" }));
  all.sort((left, right) => Number(isDmKind(left.kind)) - Number(isDmKind(right.kind)) || left.label.localeCompare(right.label));
  return needle ? all.filter((item) => item.label.toLowerCase().replace(/^#/, "").includes(needle)) : all;
}

/** Adds a target once, never past five. */
export function addTarget(chosen: readonly ForwardTarget[], target: ForwardTarget): ForwardTarget[] {
  if (chosen.some((item) => item.id === target.id) || chosen.length >= FORWARD_MAX) return [...chosen];
  return [...chosen, target];
}
export const removeTarget = (chosen: readonly ForwardTarget[], id: string) => chosen.filter((item) => item.id !== id);

/** A refused target's reason (400 FORWARD_REFUSED: nothing was sent). */
export function refusalText(code: string): string {
  if (code === "NOT_A_MEMBER") return "You can't post there";
  if (code === "CHANNEL_ARCHIVED") return "It is archived";
  if (code === "NOT_FOUND") return "No longer available";
  return "Refused";
}

/** The picker's line: the count, or the limit reached. */
export function forwardHint(count: number): string {
  if (count >= FORWARD_MAX) return `That's the most: a message can be forwarded to ${FORWARD_MAX} conversations at once.`;
  if (!count) return `Up to ${FORWARD_MAX} conversations.`;
  return `${count} of ${FORWARD_MAX} chosen.`;
}

/** Where a forward came from, as its card's first line. */
export function forwardSourceLabel(source: ForwardSource): string {
  if (source.kind === "public" && source.name) return `Forwarded from #${source.name}`;
  if (source.kind === "dm" || source.kind === "group_dm") return "Forwarded from a direct message";
  return "Forwarded from a private conversation";
}

/** After a forward: "Forwarded to #design", "Forwarded to #design and 2 more". */
export function forwardedText(labels: readonly string[]): string {
  if (!labels.length) return "Forwarded";
  if (labels.length === 1) return `Forwarded to ${labels[0]}`;
  return `Forwarded to ${labels[0]} and ${labels.length - 1} more`;
}

/** A file the forward would open to new people (409 CONFIRM_REQUIRED: your Files item outside the Attachments folder). */
export type ShareFile = { id: string; name: string };

/** The files a 409 CONFIRM_REQUIRED names, or null when the answer is something else. */
export function filesToConfirm(code: string | null, payload: unknown): ShareFile[] | null {
  if (code !== "CONFIRM_REQUIRED") return null;
  const files = (payload as { files?: unknown } | null | undefined)?.files;
  if (!Array.isArray(files)) return [];
  return files.flatMap((file: unknown) => {
    const item = file as Partial<ShareFile> | null;
    return item && typeof item === "object" && typeof item.id === "string" ? [{ id: item.id, name: typeof item.name === "string" ? item.name : "" }] : [];
  });
}

/** The inline confirmation: "People in the conversations you picked will be able to open: report.pdf". */
export function shareFilesText(files: readonly ShareFile[]): string {
  const names = files.map((file) => file.name.trim() || "an untitled file");
  return `People in the conversations you picked will be able to open: ${names.length ? names.join(", ") : "your files"}`;
}

/** 400 FORWARD_TOO_LARGE in words. */
export const FORWARD_TOO_LARGE_TEXT = "This message is too long to forward.";
