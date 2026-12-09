/**
 * The outgoing-webhook banner's words (docs/plan/MESSAGES.md §9.4, D1575, D1598): a channel whose
 * messages are sent out says so under its header. Pure and tiny: the main Messages chunk uses it.
 */

/** A list of hosts in words: "a", "a and b", "a, b and c". */
export function hostList(hosts: readonly string[]): string {
  if (hosts.length <= 1) return hosts[0] ?? "";
  return `${hosts.slice(0, -1).join(", ")} and ${hosts.at(-1)}`;
}

/** The banner under a channel's header (and the line in its details), or null. */
export function outgoingBannerText(hosts: readonly string[]): string | null {
  if (!hosts.length) return null;
  if (hosts.length <= 2) return `Messages here are sent to ${hostList(hosts)}.`;
  return `Messages here are sent to ${hosts.length} services.`;
}

/** Whether the conversation shows the banner under its header: every channel, public or private (MSG-F, D1598: one rule); never a DM. */
export const showsOutgoingBanner = (channel: { kind: string; outgoing?: { hosts: string[] } | null }) => (channel.kind === "private" || channel.kind === "public") && (channel.outgoing?.hosts.length ?? 0) > 0;
