import { describe, expect, test } from "bun:test";
import { installDom, mockApi, render } from "./support/dom";
import { SWITCH_SETTLE_MS, WorkspaceSettings } from "../src/settings/WorkspaceSettings";
import { AgentsSettings } from "../src/chat/AgentsSettings";
import { resetUnitsForTests } from "../src/ui/units";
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
    expect(titles).toEqual(["Public forms and polls", "Public booking pages", "Public townhall links", "Incoming webhooks", "Outgoing webhooks", "Agents in Messages"]);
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

// ---------------------------------------------------------------- MSG-E: agents in Messages

describe("Settings → Workspace: Agents in Messages (D1581)", () => {
  const agentsSwitch = (container: HTMLElement) => switchFor(container, "Agents in Messages");
  function setupAgents(status: { enabled: boolean; hasProvider?: boolean }) {
    const api = setup();
    api.routes["GET /agents/status"] = () => ({ ...status, canChat: true, canCreate: true, defaultModel: "m", reason: null });
    return api;
  }

  test("off by default, with its sentence; switching on asks first (Cancel changes nothing), then saves", async () => {
    const api = setupAgents({ enabled: true, hasProvider: true });
    const view = await render(<WorkspaceSettings role="admin" />);
    await view.waitFor(() => view.container.querySelector(".workspace-hooks"));
    expect(agentsSwitch(view.container).getAttribute("aria-checked")).toBe("false");
    expect(view.container.textContent).toContain("People can ask an AI agent in a channel by @mentioning it. The thread is sent to the agent's AI model; the answer is posted for everyone there, and the person who asked pays from their AI budget.");
    expect(view.container.querySelector(".workspace-switch-note")).toBeNull();
    await view.click(agentsSwitch(view.container));
    await view.waitFor(() => document.querySelector(".file-dialog")?.textContent?.includes("Switch on agents in Messages?"));
    expect(document.querySelector(".file-dialog")?.textContent).toContain("is sent to the agent's AI model provider");
    await view.click(view.button("Cancel")!);
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(0);
    await view.click(agentsSwitch(view.container));
    await view.waitFor(() => view.button("Switch on"));
    await view.click(view.button("Switch on")!);
    await view.waitFor(() => agentsSwitch(view.container).getAttribute("aria-checked") === "true");
    expect(api.calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([{ settings: { messagesAgents: true }, revision: 3 }]);
    // MSG-E fixes (C): focus is back on the switch (not the page heading).
    await view.waitFor(() => document.activeElement === agentsSwitch(view.container));
    // MSG-E closing: a second press right after it settled (a repeated Enter on the refocused switch) does nothing.
    await view.click(agentsSwitch(view.container));
    await Bun.sleep(50);
    expect(agentsSwitch(view.container).getAttribute("aria-checked")).toBe("true");
    expect(api.calls.filter((call) => call.method === "PUT")).toHaveLength(1);
    await Bun.sleep(SWITCH_SETTLE_MS);
    // Switching off saves at once.
    await view.click(agentsSwitch(view.container));
    await view.waitFor(() => agentsSwitch(view.container).getAttribute("aria-checked") === "false");
    expect(api.calls.filter((call) => call.method === "PUT").at(-1)!.body).toEqual({ settings: { messagesAgents: false }, revision: 4 });
  });

  test("without an AI provider: a quiet line, and the switch stays usable", async () => {
    setupAgents({ enabled: true, hasProvider: false });
    const view = await render(<WorkspaceSettings role="admin" />);
    const note = await view.waitFor(() => view.container.querySelector(".workspace-switch-note"));
    expect(note.textContent).toBe("Set up an AI provider in Settings → AI first.");
    expect(agentsSwitch(view.container).disabled).toBe(false);
    // MSG-E fixes (C): the note describes the switch and links to Settings → AI.
    expect(agentsSwitch(view.container).getAttribute("aria-describedby")?.split(" ")).toContain(note.id);
    expect(note.querySelector("a")?.getAttribute("href")).toBe("/settings/ai");
  });

  test("members see no switch (and nothing asks for the AI status)", async () => {
    const api = setupAgents({ enabled: false });
    const view = await render(<WorkspaceSettings role="member" />);
    await view.waitFor(() => view.container.querySelector(".ui-settings-grid"));
    expect(view.container.textContent).not.toContain("Agents in Messages");
    expect(api.calls.some((call) => call.path === "/agents/status")).toBe(false);
  });
});

// ---------------------------------------------------------------- MSG-E: the agent owner's switch (D1583)

describe("the agent editor: May use its knowledge when answering in Messages (D1583)", () => {
  const AGENT_ID = "0a6e0000-0000-4000-8000-000000000001";
  const detail = (patch: Record<string, unknown> = {}) => ({
    id: AGENT_ID, ownerId: "u1", name: "Research Agent", description: "Finds things", icon: "🔎", color: null, providerId: null, model: null, maxSteps: 4, temperature: null, maxOutputTokens: null,
    starters: [], revision: 7, createdAt: "", updatedAt: "", isOwner: true, tools: [], nookDirectWrites: false, linked: false, trifecta: false, nookAuto: true, linkState: "none",
    yourLevel: "owner", ownerName: "Ada", usesNook: false, hiddenTools: 0, providerName: null, effectiveModel: "m", vision: false, systemPrompt: "Be brief.", messagesKnowledge: false, ...patch
  });
  function setupAgent(agentPatch: Record<string, unknown>, workspace: Partial<typeof DEFAULT_WORKSPACE_SETTINGS> = {}) {
    resetUnitsForTests();
    let agent = detail(agentPatch);
    return mockApi({
      "GET /agents/status": () => ({ enabled: true, reason: null, canChat: true, canCreate: true, defaultModel: "m", hasProvider: true }),
      "GET /agents": () => ({ agents: [agent] }),
      [`GET /agents/${AGENT_ID}`]: () => ({ agent }),
      [`PATCH /agents/${AGENT_ID}`]: (call) => { agent = { ...agent, ...(call.body as object), revision: agent.revision + 1 }; return { agent }; },
      "GET /workspace/settings": () => ({ settings: { ...DEFAULT_WORKSPACE_SETTINGS, ...workspace }, revision: 1 })
    });
  }
  const mount = () => render(<AgentsSettings agentId={AGENT_ID} navigate={() => undefined} flash={() => undefined} onOpenChat={() => undefined} />);
  const box = (container: HTMLElement) => [...container.querySelectorAll<HTMLLabelElement>("label.ai-check")].find((label) => label.textContent?.includes("May use its knowledge when answering in Messages"))?.querySelector("input") ?? null;

  test("the owner: off by default, with the honest line; saved with the editor's own Save", async () => {
    const api = setupAgent({}, { messagesAgents: true });
    const view = await mount();
    const input = await view.waitFor(() => box(view.container));
    expect(input.checked).toBe(false);
    // MSG-E fixes (B2, T799): right under the checkbox, and it names the outgoing webhook.
    const hint = input.closest("label")!.nextElementSibling as HTMLElement;
    expect(hint.textContent).toContain("Answers in Messages are read by everyone in that conversation, including people who can't use this agent or open its knowledge. If a channel has an outgoing webhook, the answer, including any knowledge passages in it, is also sent outside Nook.");
    expect(input.getAttribute("aria-describedby")).toBe(hint.id);
    await view.waitFor(() => !view.container.textContent?.includes("Agents in Messages is switched off for this workspace."));
    await view.click(input);
    await view.click(view.button("Save")!);
    await view.waitFor(() => api.calls.some((call) => call.method === "PATCH"));
    expect(api.calls.find((call) => call.method === "PATCH")!.body).toMatchObject({ messagesKnowledge: true, expectedRevision: 7 });
    await view.waitFor(() => box(view.container)?.checked === true);
  });

  test("while the workspace switch is off it still shows (owners can prepare), saying so", async () => {
    setupAgent({}, { messagesAgents: false });
    const view = await mount();
    await view.waitFor(() => box(view.container));
    await view.waitFor(() => view.container.textContent?.includes("Agents in Messages is switched off for this workspace."));
  });

  test("a manager (the field present, not theirs) and a user (absent) have no checkbox; a save sends nothing for it", async () => {
    const api = setupAgent({ yourLevel: "manage", isOwner: false, messagesKnowledge: true });
    const view = await mount();
    await view.waitFor(() => view.button("Save"));
    expect(box(view.container)).toBeNull();
    // MSG-E fixes (B2): the summary already tells a manager, so a read-only line says it.
    await view.waitFor(() => view.container.textContent?.includes("Its owner lets it use its knowledge when answering in Messages."));
    await view.click(view.button("Save")!);
    await view.waitFor(() => api.calls.some((call) => call.method === "PATCH"));
    expect(api.calls.find((call) => call.method === "PATCH")!.body).not.toHaveProperty("messagesKnowledge");
  });

  test("an owner whose summary lacks the field (an older server) has no checkbox", async () => {
    setupAgent({ messagesKnowledge: undefined });
    const view = await mount();
    await view.waitFor(() => view.button("Save"));
    expect(box(view.container)).toBeNull();
  });
});
