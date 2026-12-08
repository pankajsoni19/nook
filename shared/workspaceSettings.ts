/**
 * Workspace settings for the modules (§B.8, §B.16; 085 `team_settings` keys) and the per-person unit
 * preferences. Read by everyone signed in; changed by admins (`PUT /api/workspace/settings`).
 *
 * - `publicForms`, `publicBookingPages`, `publicTownhall`: whether members may create public links
 *   (forms and polls; booking pages; townhall audience links, D1382 — before, under publicForms). **On by default** (§G.1 Q2). Turning one off makes its public routes 404 at once
 *   and keeps the links (D810).
 * - `defaultCurrency`: the workspace currency (ISO 4217), per-project and per-deal overrides aside.
 * - `messagesIncomingWebhooks` (on by default) and `messagesOutgoingWebhooks` (off by default): Messages'
 *   webhooks (D1576). Off: nothing of that direction can be created or re-enabled, incoming URLs answer
 *   404, nothing is queued or sent; existing webhooks are kept and resume when switched back on.
 */
export type WorkspaceSettings = {
  publicForms: boolean;
  publicBookingPages: boolean;
  /** D1382: townhall audience links. Migration 160 seeds it from publicForms, so upgrades keep their behaviour. */
  publicTownhall: boolean;
  defaultCurrency: string;
  /** D1576: Messages' incoming webhooks (channel URLs that post). */
  messagesIncomingWebhooks: boolean;
  /** D1576: Messages' outgoing webhooks (channel messages sent to other hosts). */
  messagesOutgoingWebhooks: boolean;
  /**
   * MSG-E (D1581, migration 177): "Agents in Messages", off by default. On, people whose role may
   * chat can @mention the Chat module's agents they may use in channels and their notes-to-self; the
   * run is theirs (their slots and budget). Off: no new runs (running ones finish), no agents offered.
   */
  messagesAgents: boolean;
};

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = {
  publicForms: true, publicBookingPages: true, publicTownhall: true, defaultCurrency: "USD", messagesIncomingWebhooks: true, messagesOutgoingWebhooks: false, messagesAgents: false
};

/** GET /api/workspace/settings. */
export type WorkspaceSettingsState = { settings: WorkspaceSettings; defaults: WorkspaceSettings; revision: number };
/** PUT /api/workspace/settings body (admins): a partial change plus the revision it was based on. */
export type WorkspaceSettingsPut = { settings: Partial<WorkspaceSettings>; revision: number };

/**
 * Unit preferences per person (GET/PUT /api/preferences/units): week start (0 = Sunday, 1 = Monday,
 * 6 = Saturday), how durations are written, and whether a bare number typed as a duration is minutes or hours.
 */
export type UnitPreferences = { weekStart: 0 | 1 | 6; durationFormat: "hm" | "colon"; bareDuration: "minutes" | "hours" };
export const DEFAULT_UNIT_PREFERENCES: UnitPreferences = { weekStart: 1, durationFormat: "hm", bareDuration: "minutes" };
