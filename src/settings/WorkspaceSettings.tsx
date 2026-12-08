import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Globe2, Ruler } from "lucide-react";
import { api, ApiError } from "../api";
import { HUB_TITLE_ID } from "./hubModel";
import { settingsPath } from "../router";
import { Select } from "../ui/Select";
import { errorText, notify } from "../ui/notify";
import { setUnitPreferences, setWorkspaceSettings } from "../ui/units";
import { useConfirm } from "../ui/useConfirm";
import { MessagesWebhooksOverview } from "./MessagesWebhooksAdmin";
import { COMMON_CURRENCIES } from "../../shared/money";
import { DEFAULT_UNIT_PREFERENCES, type UnitPreferences, type WorkspaceSettings as Settings, type WorkspaceSettingsState } from "../../shared/workspaceSettings";
import "../modules.css";
import "../ui/workspace.css";

/**
 * Settings → Workspace (D836, docs/plan/WORKSPACE_MODULES.md §B.8, §B.16): each person's units (week
 * start, how durations are written, what a bare number means), and for admins the workspace currency
 * and the public page policies (forms and polls; booking pages), on by default (§G.1 Q2). The hub
 * lists it once a workspace module ships (hubModel), so Settings is unchanged until then.
 */
type UnitsState = UnitPreferences & { revision: number };

/**
 * MSG-E fixes (C): after a switch that asks first is saved, focus goes back to the switch (the confirm
 * returned it there, then the save disabled it for a moment and focus fell to the page).
 */
/** MSG-E closing: a switch that asked first ignores a toggle this soon after it settled. */
export const SWITCH_SETTLE_MS = 600;

export function refocusSwitch(switchId: string) {
  const run = () => {
    const element = document.getElementById(switchId);
    const active = document.activeElement;
    if (element && (!active || active === document.body || !active.isConnected || active.closest(".settings-content") === null || active.id === HUB_TITLE_ID || active.tagName === "H1" || active.tagName === "H2")) element.focus({ preventScroll: true });
  };
  if (typeof window === "undefined") return;
  window.requestAnimationFrame ? window.requestAnimationFrame(run) : window.setTimeout(run, 0);
}

/** Settings → AI, opened inside the app (the router follows history), else as a plain link. */
function openAiSettings(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  window.history.pushState(window.history.state, "", settingsPath("ai"));
  window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
}

function PolicySwitch({ id, title, help, checked, disabled, onChange, note }: { id: string; title: string; help: string; checked: boolean; disabled: boolean; onChange: (next: boolean) => void; note?: ReactNode }) {
  return <li className={`modules-row email-row${checked ? "" : " off"}`}>
    <span className="modules-row-text"><strong id={`${id}-label`}>{title}</strong><small id={`${id}-help`}>{help}</small>{note && <small className="workspace-switch-note" id={`${id}-note`}>{note}</small>}</span>
    <button type="button" id={`${id}-switch`} role="switch" className="modules-switch" aria-checked={checked} aria-labelledby={`${id}-label`} aria-describedby={note ? `${id}-help ${id}-note` : `${id}-help`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="modules-switch-track" aria-hidden="true"><span className="modules-switch-thumb" /></span>
      <span className="modules-switch-state" aria-hidden="true">{checked ? "On" : "Off"}</span>
    </button>
  </li>;
}

export function WorkspaceSettings({ role }: { role: string | undefined }) {
  const id = useId();
  const admin = role === "admin";
  const [units, setUnits] = useState<UnitsState | null>(null);
  const [workspace, setWorkspace] = useState<WorkspaceSettingsState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** MSG-E (D1581): whether Chat's AI is set up (agents in Messages need it); null until known. */
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const confirm = useConfirm();
  /**
   * MSG-E closing: when a switch that asks first last settled (its question answered, its save done).
   * Focus is back on the switch then, so a second Enter or Space (or a held key's repeat) within
   * SWITCH_SETTLE_MS would silently save it off again; such a toggle is ignored.
   */
  const settledAt = useRef(0);
  const justSettled = () => Date.now() - settledAt.current < SWITCH_SETTLE_MS;

  useEffect(() => {
    api<UnitsState>("/preferences/units").then(setUnits, (reason) => setError(errorText(reason, "Could not load your units")));
    api<WorkspaceSettingsState>("/workspace/settings").then(setWorkspace, () => undefined);
  }, []);
  useEffect(() => {
    if (!admin) return;
    api<{ enabled: boolean; hasProvider?: boolean }>("/agents/status").then((status) => setAiReady(status.enabled && status.hasProvider !== false), () => setAiReady(null));
  }, [admin]);

  const saveUnits = async (patch: Partial<UnitPreferences>) => {
    if (!units) return;
    setBusy(true);
    const { revision, ...current } = units;
    try {
      const next = await api<UnitsState>("/preferences/units", { method: "PUT", body: JSON.stringify({ ...current, ...patch, revision }) });
      setUnits(next);
      const { revision: _ignored, ...prefs } = next;
      setUnitPreferences(prefs);
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) { setUnits((reason.payload as { preferences?: UnitsState })?.preferences ?? units); notify.warning("Your units were changed in another window. Showing those."); }
      else notify.error(errorText(reason, "Could not save your units"));
    } finally { setBusy(false); }
  };
  const saveWorkspace = async (patch: Partial<Settings>) => {
    if (!workspace) return;
    setBusy(true);
    try {
      const next = await api<WorkspaceSettingsState>("/workspace/settings", { method: "PUT", body: JSON.stringify({ settings: patch, revision: workspace.revision }) });
      setWorkspace(next);
      setWorkspaceSettings(next.settings);
      notify.success("Saved");
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) {
        const payload = reason.payload as { settings?: Settings; revision?: number } | null;
        if (payload?.settings && payload.revision !== undefined) setWorkspace({ ...workspace, settings: payload.settings, revision: payload.revision });
        notify.warning("Another admin changed these settings. Showing theirs.");
      } else notify.error(errorText(reason, "Could not save the workspace settings"));
    } finally { setBusy(false); }
  };

  const prefs = units ?? { ...DEFAULT_UNIT_PREFERENCES, revision: 0 };
  return <section className="settings-content workspace-settings" aria-labelledby={HUB_TITLE_ID} aria-busy={units === null || undefined}>
    <div className="settings-section-heading"><span className="settings-icon"><Ruler /></span><div><h3>Your units</h3><p>How weeks, durations, and timesheets read for you.</p></div></div>
    {error && <p className="ui-field-error" role="alert">{error}</p>}
    <div className="ui-settings-grid">
      <div className="ui-field"><span id={`${id}-week`}>Week starts on</span>
        <Select labelledBy={`${id}-week`} value={String(prefs.weekStart) as "0" | "1" | "6"} disabled={busy || !units} onChange={(value) => { void saveUnits({ weekStart: Number(value) as 0 | 1 | 6 }); }}
          options={[{ value: "1", label: "Monday" }, { value: "0", label: "Sunday" }, { value: "6", label: "Saturday" }]} /></div>
      <div className="ui-field"><span id={`${id}-format`}>Durations</span>
        <Select labelledBy={`${id}-format`} value={prefs.durationFormat} disabled={busy || !units} onChange={(durationFormat) => { void saveUnits({ durationFormat }); }}
          options={[{ value: "hm", label: "1h 30m" }, { value: "colon", label: "1:30" }]} /></div>
      <div className="ui-field"><span id={`${id}-bare`}>A number alone means</span>
        <Select labelledBy={`${id}-bare`} value={prefs.bareDuration} disabled={busy || !units} onChange={(bareDuration) => { void saveUnits({ bareDuration }); }}
          options={[{ value: "minutes", label: "Minutes (45 = 45m)" }, { value: "hours", label: "Hours (2 = 2h)" }]} /></div>
    </div>
    {admin && workspace && <>
      <div className="settings-section-heading" style={{ marginTop: 28 }}><span className="settings-icon"><Globe2 /></span><div><h3>Workspace</h3><p>For everyone in this workspace. Only admins change these.</p></div></div>
      <div className="ui-field" style={{ maxWidth: 240 }}><span id={`${id}-currency`}>Currency</span>
        <Select labelledBy={`${id}-currency`} value={workspace.settings.defaultCurrency} disabled={busy} searchable onChange={(defaultCurrency) => { void saveWorkspace({ defaultCurrency }); }}
          options={[...new Set([workspace.settings.defaultCurrency, ...COMMON_CURRENCIES])].map((code) => ({ value: code, label: code }))} /></div>
      <ul className="modules-list" style={{ marginTop: 16 }}>
        <PolicySwitch id={`${id}-forms`} title="Public forms and polls" help="Members can share forms and polls with people outside the workspace. Turning it off closes every public form link at once; the links come back if you turn it on again." checked={workspace.settings.publicForms} disabled={busy} onChange={(publicForms) => { void saveWorkspace({ publicForms }); }} />
        <PolicySwitch id={`${id}-booking`} title="Public booking pages" help="Members can publish booking pages people outside the workspace use to book time. Turning it off hides every booking page at once." checked={workspace.settings.publicBookingPages} disabled={busy} onChange={(publicBookingPages) => { void saveWorkspace({ publicBookingPages }); }} />
        <PolicySwitch id={`${id}-townhall`} title="Public townhall links" help="Hosts can turn on an audience link so people without an account ask, upvote, and vote in a townhall session. Turning it off closes every audience link at once; they come back if you turn it on again." checked={workspace.settings.publicTownhall} disabled={busy} onChange={(publicTownhall) => { void saveWorkspace({ publicTownhall }); }} />
        {/* Messages (D1576): each webhook direction behind its own switch; outgoing asks first, since content then leaves the workspace. */}
        <PolicySwitch id={`${id}-hooks-in`} title="Incoming webhooks" help="Channel managers can create a secret URL that lets other tools post into their channel. Nothing can be read through it." checked={workspace.settings.messagesIncomingWebhooks} disabled={busy} onChange={(messagesIncomingWebhooks) => { void saveWorkspace({ messagesIncomingWebhooks }); }} />
        <PolicySwitch id={`${id}-hooks-out`} title="Outgoing webhooks" help="Channel managers can have a channel's messages sent to a web address they choose. Members see a notice in the channel." checked={workspace.settings.messagesOutgoingWebhooks} disabled={busy}
          onChange={(messagesOutgoingWebhooks) => { void (async () => {
            if (justSettled()) return;
            // No toast over the question (QA 390: an earlier "Saved" covered its text); "Saved" comes after it closes.
            if (messagesOutgoingWebhooks) notify.dismiss();
            if (messagesOutgoingWebhooks && !await confirm.ask({ title: "Switch on outgoing webhooks?", message: "Channel managers will be able to send their channel's messages (their text, who wrote them, the channel's name, and the names, types and sizes of their files) to a web address outside this workspace. Each one asks them to confirm it's you, is recorded in the audit log, and shows a notice to the channel's members. You can switch it off at any time: sending stops at once.", confirmLabel: "Switch on" })) return;
            settledAt.current = Date.now();
            await saveWorkspace({ messagesOutgoingWebhooks });
            settledAt.current = Date.now();
            refocusSwitch(`${id}-hooks-out-switch`);
          })(); }} />
        {/* MSG-E (D1581): agents in conversations; switching on asks first, since thread text then goes to an AI model provider. */}
        <PolicySwitch id={`${id}-agents`} title="Agents in Messages" help="People can ask an AI agent in a channel by @mentioning it. The thread is sent to the agent's AI model; the answer is posted for everyone there, and the person who asked pays from their AI budget."
          checked={workspace.settings.messagesAgents} disabled={busy}
          note={aiReady === false ? <>Set up an AI provider in <a href={settingsPath("ai")} onClick={openAiSettings}>Settings → AI</a> first.</> : null}
          onChange={(messagesAgents) => { void (async () => {
            if (justSettled()) return;
            if (messagesAgents) notify.dismiss();
            if (messagesAgents && !await confirm.ask({ title: "Switch on agents in Messages?", message: "People who may use an agent will be able to @mention it in channels and in their own notes. The thread it is asked in (its text, who wrote it, and the names of its files) is sent to the agent's AI model provider, the answer is posted for everyone in the conversation, and the person who asked pays from their AI budget. Agents are never offered in direct messages with other people. You can switch it off at any time: new requests stop at once.", confirmLabel: "Switch on" })) return;
            settledAt.current = Date.now();
            await saveWorkspace({ messagesAgents });
            settledAt.current = Date.now();
            refocusSwitch(`${id}-agents-switch`);
          })(); }} />
      </ul>
      <MessagesWebhooksOverview version={workspace.revision} />
    </>}
    {confirm.confirmElement}
  </section>;
}
