import { describe, expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import { WorkspaceSettings } from "../src/settings/WorkspaceSettings";
import { DEFAULT_WORKSPACE_SETTINGS } from "../shared/workspaceSettings";
import type { AdminWebhooksResponse } from "../shared/messageWebhooks";

/**
 * Settings → Workspace's Messages webhook switches (D1576): incoming on and outgoing off by default,
 * outgoing asks before switching on, both save with the screen's own PUT; the overview names public
 * channels only and counts the private ones (D73). The other policies are unchanged.
 */

installDom("http://nook.test/settings/workspace");

const overview: AdminWebhooksResponse = {
  switches: { incoming: true, outgoing: false },
  counts: { incoming: 2, outgoing: 1 },
  public: [{ channelId: "c1", channelName: "deploys", webhookName: "Grafana alerts", direction: "incoming", host: null, paused: false }]
};

function setup() {
  let settings = { ...DEFAULT_WORKSPACE_SETTINGS };
  let revision = 3;
  const api = mockApi({
    "GET /preferences/units": () => ({ weekStart: 1, durationFormat: "hm", bareDuration: "minutes", revision: 1 }),
    "GET /workspace/settings": () => ({ settings, revision }),
    "PUT /workspace/settings": (call) => {
      settings = { ...settings, ...(call.body as { settings: typeof settings }).settings };
      revision += 1;
      return { settings, revision };
    },
    "GET /messages/admin/webhooks": () => overview
  });
  return api;
}
const switchFor = (container: HTMLElement, title: string) => {
  const label = [...container.querySelectorAll("strong")].find((element) => element.textContent === title)!;
  return container.querySelector<HTMLButtonElement>(`button[aria-labelledby="${label.id}"]`)!;
};

describe("Settings → Workspace: Messages webhooks (D1576)", () => {
  test("two switches with one honest sentence each; incoming on, outgoing off by default; the other policies unchanged", async () => {
    setup();
    const view = await render(<WorkspaceSettings role="admin" />);
    await view.waitFor(() => view.container.querySelector(".workspace-hooks"));
    const titles = [...view.container.querySelectorAll(".modules-row strong")].map((element) => element.textContent);
    expect(titles).toEqual(["Public forms and polls", "Public booking pages", "Public townhall links", "Incoming webhooks", "Outgoing webhooks"]);
    expect(switchFor(view.container, "Incoming webhooks").getAttribute("aria-checked")).toBe("true");
    expect(switchFor(view.container, "Outgoing webhooks").getAttribute("aria-checked")).toBe("false");
    expect(view.container.textContent).toContain("Channel managers can create a secret URL that lets other tools post into their channel. Nothing can be read through it.");
    expect(view.container.textContent).toContain("Channel managers can have a channel's messages sent to a web address they choose. Members see a notice in the channel.");
  });

  test("switching outgoing on asks first (Cancel changes nothing); switching incoming off saves at once", async () => {
    const api = setup();
    const view = await render(<WorkspaceSettings role="admin" />);
    await view.waitFor(() => view.container.querySelector(".workspace-hooks"));
    await view.click(switchFor(view.container, "Outgoing webhooks"));
    await view.waitFor(() => document.querySelector(".file-dialog")?.textContent?.includes("Switch on outgoing webhooks?"));
    await view.click(view.button("Cancel")!);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    await view.click(switchFor(view.container, "Outgoing webhooks"));
    await view.waitFor(() => view.button("Switch on"));
    await view.click(view.button("Switch on")!);
    await view.waitFor(() => switchFor(view.container, "Outgoing webhooks").getAttribute("aria-checked") === "true");
    expect(api.calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([{ settings: { messagesOutgoingWebhooks: true }, revision: 3 }]);
    await view.click(switchFor(view.container, "Incoming webhooks"));
    await view.waitFor(() => switchFor(view.container, "Incoming webhooks").getAttribute("aria-checked") === "false");
    expect(api.calls.filter((call) => call.method === "PUT").at(-1)!.body).toEqual({ settings: { messagesIncomingWebhooks: false }, revision: 4 });
    expect(document.querySelector(".file-dialog")).toBeNull();
  });

  test("the overview: counts, a table of public channels only, private ones as a count", async () => {
    setup();
    const view = await render(<WorkspaceSettings role="admin" />);
    const hooks = await view.waitFor(() => view.container.querySelector(".workspace-hooks"));
    expect(hooks.querySelector(".workspace-hooks-counts")?.textContent).toBe("2 incoming and 1 outgoing webhooks in use.");
    expect([...hooks.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))).toEqual([["#deploys", "Grafana alerts", "Incoming", "—", "Active"]]);
    expect(hooks.textContent).toContain("And 2 in private channels.");
  });

  test("members see neither the switches nor the overview", async () => {
    setup();
    const view = await render(<WorkspaceSettings role="member" />);
    await view.waitFor(() => view.container.querySelector(".ui-settings-grid"));
    expect(view.container.textContent).not.toContain("Incoming webhooks");
    expect(view.container.querySelector(".workspace-hooks")).toBeNull();
  });
});
