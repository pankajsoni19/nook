import { useEffect, useState } from "react";
import { api } from "../api";
import type { AdminWebhooksResponse } from "../../shared/messageWebhooks";
import { privateWebhooksLine, webhookCountsLine } from "../messages/webhookModel";
import "./messagesWebhooksAdmin.css";

/**
 * Settings → Workspace, under the two Messages webhook switches (D1576): how many webhooks exist per
 * direction, and which ones in PUBLIC channels (channel, webhook, direction, host, state). Private
 * channels are counted, never named (admins do not see private channels, D73). Reloads when the
 * switches change (`version`).
 */
export function MessagesWebhooksOverview({ version }: { version: unknown }) {
  const [data, setData] = useState<AdminWebhooksResponse | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api<AdminWebhooksResponse>("/messages/admin/webhooks").then((result) => { if (live) { setData(result); setFailed(false); } }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [version]);
  if (failed) return <p className="workspace-hooks-note" role="status">The webhooks in use could not be loaded.</p>;
  if (!data) return <p className="workspace-hooks-note" role="status">Loading the webhooks in use…</p>;
  const privateLine = privateWebhooksLine(data);
  return <div className="workspace-hooks">
    <p className="workspace-hooks-counts">{webhookCountsLine(data.counts)}</p>
    {data.public.length > 0 && <div className="workspace-hooks-table" role="region" aria-label="Webhooks in public channels" tabIndex={0}>
      <table>
        <thead><tr><th scope="col">Channel</th><th scope="col">Webhook</th><th scope="col">Direction</th><th scope="col">Sends to</th><th scope="col">State</th></tr></thead>
        <tbody>{data.public.map((row, index) => <tr key={`${row.channelId}-${index}`}>
          <td data-label="Channel">#{row.channelName}</td><td data-label="Webhook">{row.webhookName}</td><td data-label="Direction">{row.direction === "incoming" ? "Incoming" : "Outgoing"}</td><td data-label="Sends to">{row.host ?? "—"}</td>
          <td data-label="State">{!data.switches[row.direction] ? "Off for this workspace" : row.paused ? "Paused" : "Active"}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {privateLine && <p className="workspace-hooks-note">{privateLine}</p>}
  </div>;
}
