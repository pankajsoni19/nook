import { db } from "../db";
import { readWorkspaceSettings } from "../workspaceSettings";
import type { MessageAuthor } from "../../shared/messages";
import type { WebhookDirection } from "../../shared/messageWebhooks";

/**
 * The small, dependency-free part of Messages' webhooks (docs/plan/MESSAGES.md §9.3–9.5) that the
 * service needs while it builds views: the admin switches, whether a webhook works now, the hosts the
 * banner names, and the author of a message an incoming webhook posted. The rest is in webhooks.ts,
 * outgoing.ts and webhookDispatch.ts.
 */

/** The admin switch of a direction (D1576): incoming on by default, outgoing off. Read on every use. */
export function webhookSwitch(direction: WebhookDirection) {
  const settings = readWorkspaceSettings();
  return direction === "incoming" ? settings.messagesIncomingWebhooks : settings.messagesOutgoingWebhooks;
}

/**
 * SQL (alias `w`, channel alias `wc`): a webhook that works now, apart from its admin switch: not
 * revoked or paused, its creator's account live (a blocked or removed creator stops it, so nobody
 * keeps posting or receiving under a name that is no longer accountable), its channel a live,
 * unarchived channel (never a DM).
 */
export const ACTIVE_WEBHOOK_SQL = `(w.revoked_at IS NULL AND w.paused_at IS NULL
  AND EXISTS (SELECT 1 FROM users cu WHERE cu.id = w.created_by AND cu.disabled_at IS NULL)
  AND wc.deleted_at IS NULL AND wc.archived_at IS NULL AND wc.kind IN ('public','private'))`;

/** The host of a URL, lower-case, without a trailing dot ("" when it does not parse). */
export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
};

/** The destination hosts of a channel's active outgoing webhooks (the banner, D1575); [] while the switch is off. */
export function outgoingHosts(channelId: string): string[] {
  if (!webhookSwitch("outgoing")) return [];
  const rows = db.query(`SELECT w.url FROM message_webhooks w JOIN channels wc ON wc.id = w.channel_id
    WHERE w.channel_id = ? AND w.direction = 'outgoing' AND ${ACTIVE_WEBHOOK_SQL}`).all(channelId) as Array<{ url: string }>;
  return [...new Set(rows.map((row) => hostOf(row.url)).filter(Boolean))].sort();
}

type HookRow = { id: string; webhook_id?: string | null; webhook_name?: string | null; webhook_emoji?: string | null; author_user_id: string | null };

/** The authors of messages incoming webhooks posted (D1574): the name it posted under, who added the webhook, its emoji. */
export function webhookAuthors(rows: readonly HookRow[]): Map<string, MessageAuthor> {
  const result = new Map<string, MessageAuthor>();
  const hooked = rows.filter((row) => row.author_user_id === null && row.webhook_name);
  if (!hooked.length) return result;
  const ids = [...new Set(hooked.flatMap((row) => row.webhook_id ? [row.webhook_id] : []))];
  const creators = ids.length
    ? new Map((db.query(`SELECT w.id, u.id AS user_id, u.display_name FROM message_webhooks w LEFT JOIN users u ON u.id = w.created_by
        WHERE w.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Array<{ id: string; user_id: string | null; display_name: string | null }>)
        .map((row) => [row.id, row.user_id && row.display_name ? { id: row.user_id, name: row.display_name } : null]))
    : new Map<string, { id: string; name: string } | null>();
  for (const row of hooked) {
    result.set(row.id, {
      id: row.webhook_id ?? "", name: row.webhook_name!, kind: "webhook", avatarUrl: null,
      addedBy: row.webhook_id ? creators.get(row.webhook_id) ?? null : null, emoji: row.webhook_emoji ?? null
    });
  }
  return result;
}
