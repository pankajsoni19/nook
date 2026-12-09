import type { LucideIcon } from "lucide-react";
import type { SearchSection } from "../../shared/workspaceSearch";
import type { SearchSegment } from "../search/searchApi";
import type { SearchRendererDef } from "../workspaceModules/types";
import { workspaceModules } from "../workspaceModules/registry";
import type { NavTree } from "./navModel";
import type { PaletteEntry, PaletteGroup } from "./paletteModel";

/**
 * Search everywhere in the ⌘K palette (docs/plan/SEARCH_EVERYWHERE.md, D1340): the server's
 * `scope=all` sections, one palette group per app, each row drawn by its scope's renderer (a
 * workspace module's `searchRenderer`, or the built-in ones below for notes, cards, events, files,
 * whiteboards, collections and rows, reports, and chats). A section is shown only when its app is in
 * the person's sidebar (so a module they turned off, or one the server does not offer, never shows
 * results); the server has already applied each scope's read check (T681).
 */

/**
 * `metaSegments`: the meta line as the hit's text segments when it carries a highlighted snippet, so
 * the row marks the matched words as the search pages do (`meta` is the same text, plain).
 */
export type ResultRow = { key: string; title: string; meta?: string; metaSegments?: SearchSegment[]; href: string; icon?: LucideIcon };
/**
 * `label`: the group's heading when it is not the app's name (a module's scope, such as Messages'
 * "Channels", which keeps it apart from a later scope of the same app); absent, the app's label.
 */
export type ResultRenderer = {
  scope: string; app: string; label?: string; row: (result: Record<string, unknown>) => ResultRow | null;
  /** A last row opening the module's own results page for the query (absent: none; only Messages has one). */
  seeAll?: { label: string; href: (query: string) => string };
  /** The rows' icon when it is not the app's (a module with several scopes, each its own icon). */
  icon?: LucideIcon;
};

const text = (value: unknown) => typeof value === "string" ? value : "";
const segmentsText = (value: unknown) => Array.isArray(value) ? value.map((segment) => text((segment as { text?: unknown })?.text)).join("") : text(value);
const ref = (result: Record<string, unknown>) => {
  const value = result.ref && typeof result.ref === "object" ? result.ref as Record<string, unknown> : result;
  const href = text(value.href);
  return href.startsWith("/") && !href.startsWith("//") ? { id: text(value.id), title: text(value.title) || "Untitled", href, kind: text(value.kind) } : null;
};
/** The item a hit names (its `ref`, else a module result's own kind and id), for de-duplication (D1346). */
const itemOf = (result: Record<string, unknown>) => {
  const value = result.ref && typeof result.ref === "object" ? result.ref as Record<string, unknown> : result;
  return typeof value.kind === "string" && typeof value.id === "string" ? { kind: value.kind, id: value.id } : null;
};
const join = (...parts: unknown[]) => parts.map(text).filter(Boolean).join(" · ") || undefined;
/** A hit's segments ({ text, hit } objects only; anything else is dropped). */
const segmentsOf = (value: unknown): SearchSegment[] => Array.isArray(value)
  ? value.flatMap((segment) => segment && typeof segment === "object" && typeof (segment as { text?: unknown }).text === "string" ? [{ text: (segment as { text: string }).text, hit: (segment as { hit?: unknown }).hit === true }] : [])
  : [];
/**
 * The meta line of a hit with a snippet: the plain `meta` (the parts and the snippet, joined by " · ")
 * and, when the snippet marks a word, the same text as segments with the snippet's marks.
 */
const withSnippet = (parts: unknown[], snippet: unknown): Pick<ResultRow, "meta" | "metaSegments"> => {
  const meta = join(...parts, segmentsText(snippet));
  const segments = segmentsOf(snippet);
  if (!segments.some((segment) => segment.hit)) return { meta };
  const lead = join(...parts);
  return { meta, metaSegments: leadToFirstMark([...(lead ? [{ text: `${lead} · `, hit: false }] : []), ...segments]) };
};

/** How much text a ⌘K hint keeps before its first marked word (D1740): the row shows about 20 characters at 390 px. */
export const HINT_LEAD_CHARS = 16;
/**
 * D1740: a ⌘K row's hint is one line cut with "…" at its end, so a marked word past its width never
 * showed ("…agreed to review the launch checklist o…" for "press kit"). The hint now starts a word or
 * two before the first mark, at most HINT_LEAD_CHARS characters, after a leading "…".
 */
export function leadToFirstMark(segments: readonly SearchSegment[], maxLead = HINT_LEAD_CHARS): SearchSegment[] {
  const first = segments.findIndex((segment) => segment.hit);
  if (first <= 0) return [...segments];
  const before = segments.slice(0, first).map((segment) => segment.text).join("");
  if (before.length <= maxLead) return [...segments];
  // The last whole words that fit, cut at a space (no word starts mid-way).
  const tail = before.slice(before.length - maxLead);
  const space = tail.search(/\s/);
  const kept = (space >= 0 ? tail.slice(space) : "").replace(/^[\s·]+/, "");
  return [{ text: `…${kept}`, hit: false }, ...segments.slice(first)];
}
const day = (value: string) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};
const row = (meta: (result: Record<string, unknown>) => string | undefined | Pick<ResultRow, "meta" | "metaSegments">) => (result: Record<string, unknown>): ResultRow | null => {
  const item = ref(result);
  if (!item) return null;
  const drawn = meta(result);
  return { key: `${item.kind}:${item.id}`, title: item.title, ...(typeof drawn === "object" ? drawn : { meta: drawn }), href: item.href };
};

/** The built-in scopes' rows, by scope, with the app (sidebar id) each belongs to. */
export const CORE_RESULT_RENDERERS: readonly ResultRenderer[] = [
  { scope: "notes", app: "notes", row: row((hit) => withSnippet([hit.source === "draft" ? "Draft" : "", hit.is_owner === 0 ? `by ${text(hit.owner_name)}` : ""], hit.snippet)) },
  { scope: "cards", app: "tasks", row: row((hit) => join(hit.key, hit.board_name, hit.column_name)) },
  { scope: "events", app: "calendar", row: row((hit) => join(hit.calendarName, day(text(hit.start)), hit.recurring === true ? "Repeats" : "")) },
  { scope: "files", app: "files", row: row((hit) => withSnippet([hit.is_owner === 0 ? `by ${text(hit.owner_name)}` : ""], hit.snippet)) },
  { scope: "whiteboards", app: "whiteboards", row: row((hit) => withSnippet([hit.is_owner === 0 ? `by ${text(hit.owner_name)}` : ""], hit.snippet)) },
  { scope: "collections", app: "collections", row: row((hit) => hit.kind === "collection" ? "Collection" : withSnippet([hit.collectionName], hit.snippet)) },
  { scope: "reports", app: "reports", row: row(() => "Report") },
  { scope: "chats", app: "chat", row: row((hit) => join(hit.agentName)) }
];

/** A workspace module's renderer as a palette renderer (its app is the module's own sidebar id). */
export const moduleResultRenderer = (app: string, def: SearchRendererDef, ownIcon = false): ResultRenderer => ({
  scope: def.scope,
  app,
  label: def.label,
  row: (result) => {
    const drawn = def.row(result);
    return drawn.href.startsWith("/") && !drawn.href.startsWith("//") ? drawn : null;
  },
  ...(def.seeAll ? { seeAll: def.seeAll } : {}),
  ...(ownIcon ? { icon: def.icon } : {})
});

/** A module's renderers: its `searchRenderers` (several scopes, in order), else its one `searchRenderer`. */
export const moduleRenderers = (module: { searchRenderer?: SearchRendererDef; searchRenderers?: readonly SearchRendererDef[] }): readonly SearchRendererDef[] =>
  module.searchRenderers ?? (module.searchRenderer ? [module.searchRenderer] : []);

/** The built-in renderers and every registered workspace module's. */
export const paletteResultRenderers = (): ResultRenderer[] => [
  ...CORE_RESULT_RENDERERS,
  // A module with several scopes draws each with its own icon (Messages: # for channels, a bubble for messages).
  ...workspaceModules().flatMap((module) => moduleRenderers(module).map((def) => moduleResultRenderer(module.id, def, Boolean(module.searchRenderers))))
];

/** Every app the person's sidebar shows, by id, with its label and icon. */
export function shownApps(tree: NavTree): Map<string, { label: string; icon: LucideIcon }> {
  return new Map([...tree.pinned, ...tree.apps].map((item) => [item.id, { label: item.label, icon: item.icon }]));
}

/** At most this many rows per app (the server sends five). */
export const PALETTE_RESULTS_PER_APP = 5;

/**
 * The palette groups for a `scope=all` response, in the server's section order: one per shown app
 * with results, its rows drawn by the scope's renderer. A section with no renderer, an app not in the
 * sidebar, a failed section, or a row without a safe in-app href is left out.
 */
export function resultGroups(sections: readonly SearchSection[], renderers: readonly ResultRenderer[], apps: ReadonlyMap<string, { label: string; icon: LucideIcon }>, query = ""): PaletteGroup[] {
  const byScope = new Map(renderers.map((renderer) => [renderer.scope, renderer]));
  return sections.flatMap((section) => {
    const renderer = byScope.get(section.scope);
    const app = renderer ? apps.get(renderer.app) : undefined;
    if (!renderer || !app || section.error) return [];
    const seen = new Set<string>();
    const entries: PaletteEntry[] = section.results.flatMap((result) => {
      if (!result || typeof result !== "object") return [];
      let drawn: ResultRow | null;
      try { drawn = renderer.row(result as Record<string, unknown>); } catch { drawn = null; }
      if (!drawn || seen.has(drawn.key)) return [];
      seen.add(drawn.key);
      const named = itemOf(result as Record<string, unknown>);
      return [{ id: `result:${section.scope}:${drawn.key}`, group: "results", label: drawn.title || "Untitled", context: app.label, icon: drawn.icon ?? renderer.icon ?? app.icon, hint: drawn.meta, ...(drawn.metaSegments?.length ? { hintSegments: drawn.metaSegments } : {}), browse: false, ...(named ? { item: named } : {}), action: { kind: "path", href: drawn.href } } satisfies PaletteEntry];
    }).slice(0, PALETTE_RESULTS_PER_APP);
    // A renderer with its own results page ends its group with "See all…" for the query (when it found something).
    const seeAll = renderer.seeAll && query.trim() && entries.length ? renderer.seeAll.href(query.trim()) : null;
    if (renderer.seeAll && seeAll && seeAll.startsWith("/") && !seeAll.startsWith("//")) {
      entries.push({ id: `result:${section.scope}:see-all`, group: "results", label: renderer.seeAll.label, context: app.label, icon: renderer.icon ?? app.icon, hint: "Results page", browse: false, action: { kind: "path", href: seeAll } });
    }
    return entries.length ? [{ id: "results", key: `results:${section.scope}`, label: renderer.label ?? app.label, entries }] : [];
  });
}
