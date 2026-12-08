/**
 * Messages UI test harness (tests/messagesUi*.test.tsx): an in-memory fake of the Messages API behind
 * `fetch`, a controllable EventSource, phone and touch emulation through `matchMedia`, and the app
 * mounted with a real route that follows `history` (so Back and Forward drive it as in the browser).
 * Everything is undone after each test.
 */
import { afterEach } from "bun:test";
import { useEffect, useState } from "react";
import MessagesApp, { resetMessagesAppForTests } from "../../src/messages/MessagesApp";
import { resetSidebarBadgeForTests } from "../../src/messages/sidebarBadge";
import { formatMessagesPath, parseMessagesRoute } from "../../src/messages/routeModel";
import { resetMessagesStoreForTests } from "../../src/messages/store";
import { resetMentionableCache } from "../../src/messages/useComposerMentions";
import { resetLazyParts } from "../../src/messages/lazyPart";
import type { BrowseChannel, MentionableAgent, PostResult, ChannelMemberView, ChannelSummary, ChannelView, FollowedThread, MentionHit, MessageAuthor, MessageView, PinsPage, SearchHit, SearchSuggestion } from "../../shared/messages";
import type { Role } from "../../src/team/teamRoles";
import { render, type Rendered } from "./dom";
import { popStateClosedDialog, takeDialogSentinelEntry, whenHistorySettled } from "../../src/historyDialogs";
import { readHistoryDepth, withHistoryDepth } from "../../src/appShellNavigation";
import { ME } from "./messagesFixtures";
import type { ChannelWebhooksResponse } from "../../shared/messageWebhooks";
import { resetCardClicksForTests } from "../../src/messages/CardActions";
import { resetIntegrationsForTests } from "../../src/messages/Integrations";

export type Call = { method: string; path: string; body: any };
type Handler = (match: RegExpMatchArray, call: Call) => unknown;
export type Answer = { status: number; body: unknown };
export const answer = (status: number, body: unknown): Answer => ({ status, body });
const isAnswer = (value: unknown): value is Answer => Boolean(value && typeof value === "object" && "status" in (value as object) && "body" in (value as object) && Object.keys(value as object).length === 2);

/** The fake server's data. Tests change it, or add `overrides` (tried first) for one route. */
export type FakeData = {
  channels: ChannelSummary[];
  views: ChannelView[];
  messages: Record<string, MessageView[]>;
  members: Record<string, ChannelMemberView[]>;
  threads: Record<string, MessageView[]>;
  /** MSG-B routes' answers (absent: empty lists). */
  b?: {
    candidates?: MessageAuthor[];
    openDm?: ChannelView;
    mentionable?: Array<MessageAuthor & { member: boolean }>;
    canMentionChannel?: boolean;
    threads?: FollowedThread[];
    mentions?: MentionHit[];
    hits?: SearchHit[];
  };
  /** MSG-C routes' answers (absent: empty lists, plain successes). */
  c?: {
    pins?: Record<string, PinsPage["pins"]>;
    suggestions?: SearchSuggestion[];
    archived?: BrowseChannel[];
    keyReachWidened?: boolean;
  };
  /** MSG-D routes' answers (absent: a member's empty Integrations, a click sent to Deploy Bot, a password account). */
  d?: {
    webhooks?: ChannelWebhooksResponse;
    bots?: MessageAuthor[];
    sentTo?: string;
    twoFactor?: boolean;
  };
  /** MSG-E routes' answers: the agents the @ list offers, and what a post that mentions one answers (absent: no `agent` field). */
  e?: {
    agents?: MentionableAgent[];
    postAgent?: (markdown: string) => PostResult["agent"];
    /** Match people and agents by the query (as the server does); off: every one, whatever is typed. */
    filter?: boolean;
  };
};

/** The mentions a posted message's Markdown records, as the fake server answers them: `users` by the label written. */
export function recordedMentions(markdown: string, channelId: string): MessageView["mentions"] {
  const users: Record<string, string> = {};
  for (const match of markdown.matchAll(/@\[([^\]\n]{1,120})\]\(user:([0-9a-f-]{36})\)/gi)) users[match[2]!.toLowerCase()] = match[1]!;
  const channel = new RegExp(`@\\[[^\\]\\n]{1,120}\\]\\(channel:${channelId}\\)`, "i").test(markdown);
  return { users, channel, me: false };
}

export function fakeServer(data: FakeData) {
  const calls: Call[] = [];
  const overrides: Array<[string, RegExp, Handler]> = [];
  let seq = 10_000;
  const view = (ref: string) => data.views.find((item) => item.id === ref || item.shortId === ref);
  const routes: Array<[string, RegExp, Handler]> = [
    ["GET", /^\/messages\/bootstrap$/, () => ({ channels: data.channels, lastEventId: 1 })],
    ["GET", /^\/messages\/channels\?(?=.*archived=1)(.*)$/, () => ({ channels: data.c?.archived ?? [], nextCursor: null })],
    ["GET", /^\/messages\/channels\?(.*)$/, () => ({ channels: data.views.filter((item) => item.kind === "public").map((item) => ({ id: item.id, shortId: item.shortId, name: item.name, topic: item.topic, href: item.href, memberCount: item.memberCount, joined: item.you.role !== null })), nextCursor: null })],
    ["GET", /^\/messages\/channels\/([^/?]+)$/, (m) => view(m[1]!) ? { channel: view(m[1]!) } : answer(404, { error: "Not found", code: "NOT_FOUND" })],
    ["GET", /^\/messages\/channels\/([^/?]+)\/messages(?:\?(.*))?$/, (m) => {
      const list = data.messages[m[1]!] ?? [];
      const query = new URLSearchParams(m[2] ?? "");
      const limit = Number(query.get("limit") ?? 50);
      if (query.has("after")) { const after = Number(query.get("after")); const rest = list.filter((item) => item.seq > after); return { messages: rest.slice(0, limit), hasMoreBefore: true, hasMoreAfter: rest.length > limit }; }
      if (query.has("before")) { const before = Number(query.get("before")); const rest = list.filter((item) => item.seq < before); return { messages: rest.slice(-limit), hasMoreBefore: rest.length > limit, hasMoreAfter: true }; }
      return { messages: list.slice(-limit), hasMoreBefore: list.length > limit, hasMoreAfter: false };
    }],
    ["POST", /^\/messages\/channels\/([^/]+)\/messages$/, (m, call) => {
      seq += 1;
      const posted: MessageView = {
        id: `00000000-0000-4000-a000-${String(seq).padStart(12, "0")}`, seq, channelId: m[1]!, threadRootId: call.body.threadRootId ?? null, broadcast: Boolean(call.body.broadcast), kind: "user",
        author: ME, via: null, markdown: call.body.markdown, blocks: null, text: call.body.markdown, system: null, clientId: call.body.clientId, createdAt: new Date().toISOString(),
        editedAt: null, deleted: false, replyCount: 0, lastReplyAt: null, replyUsers: [], reactions: [], href: `/messages/x/m/${seq}`,
        // As the server records them (D1538): the mentions written, by the label written (review C A2: the client trusts only these).
        mentions: recordedMentions(call.body.markdown ?? "", m[1]!)
      } as MessageView;
      // MSG-E: a post that started an agent run records its agent mention (D1548 extended); a refused one records nothing.
      const agent = data.e?.postAgent?.(call.body.markdown ?? "");
      const agentToken = /@\[([^\]\n]{1,120})\]\(agent:([0-9a-f-]{36})\)/i.exec(call.body.markdown ?? "");
      if (agent && "started" in agent && agentToken) posted.mentions = { ...posted.mentions, agents: { [agentToken[2]!.toLowerCase()]: agentToken[1]! } };
      if (posted.threadRootId) (data.threads[posted.threadRootId] ??= []).push(posted);
      if (!posted.threadRootId || posted.broadcast) (data.messages[m[1]!] ??= []).push(posted);
      return { message: posted, duplicate: false, ...(agent ? { agent } : {}) };
    }],
    ["PATCH", /^\/messages\/messages\/([^/]+)$/, (m, call) => {
      for (const list of Object.values(data.messages)) {
        const at = list.findIndex((item) => item.id === m[1]);
        if (at >= 0) { list[at] = { ...list[at]!, markdown: call.body.markdown, editedAt: new Date().toISOString() }; return { message: list[at] }; }
      }
      return answer(404, { error: "Not found", code: "NOT_FOUND" });
    }],
    ["DELETE", /^\/messages\/messages\/([^/]+)$/, () => ({ deleted: true })],
    ["GET", /^\/messages\/messages\/([^/]+)\/thread(?:\?.*)?$/, (m) => {
      const root = Object.values(data.messages).flat().find((item) => item.id === m[1]);
      return root ? { root, replies: data.threads[m[1]!] ?? [], hasMore: false } : answer(404, { error: "Not found", code: "NOT_FOUND" });
    }],
    ["GET", /^\/messages\/messages\/([^/]+)$/, (m) => {
      const found = Object.values(data.messages).flat().find((item) => item.id === m[1]);
      return found ? { message: found } : answer(404, { error: "Not found", code: "NOT_FOUND" });
    }],
    ["GET", /^\/messages\/channels\/([^/]+)\/members$/, (m) => ({ members: data.members[m[1]!] ?? [] })],
    ["GET", /^\/messages\/channels\/([^/]+)\/addable\?.*$/, () => ({ users: [] })],
    ["POST", /^\/messages\/channels\/([^/]+)\/(read|unread)$/, (_m, call) => ({ lastReadSeq: call.body.seq, unread: false })],
    ["POST", /^\/messages\/channels\/([^/]+)\/join$/, (m) => {
      const found = view(m[1]!)!;
      const joined = { ...found, you: { ...found.you, level: "post" as const, role: "member" as const, canPost: true, canJoin: false, canLeave: true, lastReadSeq: 0 } };
      data.views = data.views.map((item) => item.id === found.id ? joined : item);
      return { channel: joined };
    }],
    ["POST", /^\/messages\/channels\/([^/]+)\/leave$/, () => ({ removed: true })],
    ["PUT", /^\/reactions\/message\/([^/]+)\/([^/]+)$/, (m) => ({ reactions: [{ emoji: decodeURIComponent(m[2]!), count: 1, reacted: true, names: [], more: 0 }] })],
    ["DELETE", /^\/reactions\/message\/([^/]+)\/([^/]+)$/, () => ({ reactions: [] })],
    // MSG-B (docs/plan/API_CONTRACTS.md "Messages MSG-B"): empty answers unless a test sets `data.b` or an override.
    ["GET", /^\/messages\/dm-candidates(?:\?.*)?$/, () => ({ people: data.b?.candidates ?? [], bots: data.d?.bots ?? [] })],
    ["POST", /^\/messages\/dms$/, () => data.b?.openDm ? { channel: data.b.openDm, created: true } : answer(400, { error: "Unknown", code: "UNKNOWN_USER" })],
    ["POST", /^\/messages\/channels\/([^/]+)\/hide$/, () => ({ hidden: true })],
    ["GET", /^\/messages\/channels\/([^/]+)\/mentionable(?:\?(.*))?$/, (m) => {
      // MSG-E: with `e.filter`, names are matched by the query as the server does (people and agents).
      const typed = (new URLSearchParams(m[2] ?? "").get("q") ?? "").toLowerCase();
      const match = (name: string) => !data.e?.filter || name.toLowerCase().includes(typed);
      return { people: (data.b?.mentionable ?? []).filter((person) => match(person.name)), canMentionChannel: data.b?.canMentionChannel ?? false, agents: (data.e?.agents ?? []).filter((item) => match(item.name)) };
    }],
    // MSG-E: Cancel on an agent's "Thinking…" row (tests override for the refusals). MSG-E fixes (B5): the row goes.
    ["POST", /^\/messages\/messages\/([^/]+)\/agent\/cancel$/, (m) => {
      const found = [...Object.values(data.messages).flat(), ...Object.values(data.threads).flat()].find((item) => item.id === m[1]);
      if (!found) return answer(404, { error: "Not found", code: "NOT_FOUND" });
      for (const [rootId, replies] of Object.entries(data.threads)) data.threads[rootId] = replies.filter((item) => item.id !== found.id);
      return { cancelled: true, messageId: found.id, threadRootId: found.threadRootId };
    }],
    ["PUT", /^\/messages\/messages\/([^/]+)\/follow$/, (m) => ({ threadRootId: m[1], following: true, threadUnread: 0, lastReadSeq: 0 })],
    ["DELETE", /^\/messages\/messages\/([^/]+)\/follow$/, (m) => ({ threadRootId: m[1], following: false, threadUnread: 0, lastReadSeq: 0 })],
    ["POST", /^\/messages\/messages\/([^/]+)\/thread\/read$/, (m, call) => ({ threadRootId: m[1], following: true, threadUnread: 0, lastReadSeq: call.body.seq })],
    ["GET", /^\/messages\/threads(?:\?.*)?$/, () => ({ threads: data.b?.threads ?? [], nextCursor: null })],
    ["GET", /^\/messages\/mentions(?:\?.*)?$/, () => ({ mentions: data.b?.mentions ?? [], nextCursor: null })],
    ["GET", /^\/messages\/search\/suggest(?:\?.*)?$/, () => ({ suggestions: data.c?.suggestions ?? [] })],
    ["GET", /^\/messages\/search(?:\?.*)?$/, () => ({ hits: data.b?.hits ?? [], nextCursor: null })],
    // MSG-C (docs/plan/API_CONTRACTS.md "Messages MSG-C").
    ["GET", /^\/messages\/channels\/([^/?]+)\/pins$/, (m) => ({ pins: data.c?.pins?.[view(m[1]!)?.id ?? m[1]!] ?? [] })],
    ["PUT", /^\/messages\/messages\/([^/]+)\/pin$/, (m) => {
      const found = Object.values(data.messages).flat().find((item) => item.id === m[1]);
      return found ? { message: { ...found, pinned: { by: ME, at: new Date().toISOString() } } } : answer(404, { error: "Not found", code: "NOT_FOUND" });
    }],
    ["DELETE", /^\/messages\/messages\/([^/]+)\/pin$/, (m) => {
      const found = Object.values(data.messages).flat().find((item) => item.id === m[1]);
      return found ? { message: { ...found, pinned: null } } : answer(404, { error: "Not found", code: "NOT_FOUND" });
    }],
    ["POST", /^\/messages\/messages\/([^/]+)\/forward$/, (_m, call) => ({ messages: (call.body.targets as string[]).map((target, index) => ({ ...Object.values(data.messages).flat()[0]!, id: `00000000-0000-4000-b000-${String(index + 1).padStart(12, "0")}`, channelId: target, href: `/messages/x/m/f${index}` })) })],
    ["POST", /^\/messages\/channels\/([^/]+)\/(archive|unarchive)$/, (m) => {
      const found = view(m[1]!)!;
      const changed = { ...found, archivedAt: m[2] === "archive" ? new Date().toISOString() : null, you: { ...found.you, canPost: m[2] !== "archive", canPin: m[2] !== "archive", canAttach: m[2] !== "archive" && Boolean(found.you.canAttach) } };
      data.views = data.views.map((item) => item.id === found.id ? changed : item);
      if (m[2] === "archive") data.channels = data.channels.filter((item) => item.id !== found.id);
      return { channel: changed };
    }],
    ["DELETE", /^\/messages\/channels\/([^/]+)$/, (m) => {
      const found = view(m[1]!);
      data.channels = data.channels.filter((item) => item.id !== found?.id);
      data.views = data.views.filter((item) => item.id !== found?.id);
      return { deleted: true, purgeAfter: new Date(Date.now() + 30 * 86_400_000).toISOString() };
    }],
    ["POST", /^\/messages\/channels\/([^/]+)\/convert$/, (m, call) => {
      const found = view(m[1]!)!;
      const name = call.body.name ?? found.name;
      const changed = { ...found, kind: call.body.to, name, title: name, people: [], href: `/messages/${name}-${found.shortId}` };
      data.views = data.views.map((item) => item.id === found.id ? changed : item);
      return { channel: changed, keyReachWidened: data.c?.keyReachWidened ?? found.kind === "group_dm" };
    }],
    // MSG-D (docs/plan/API_CONTRACTS.md "Messages MSG-D"): defaults; tests override the rest.
    ["POST", /^\/messages\/messages\/([^/]+)\/actions$/, () => ({ ok: true, sentTo: data.d?.sentTo ?? "Deploy Bot" })],
    ["GET", /^\/messages\/channels\/([^/?]+)\/webhooks$/, () => data.d?.webhooks ?? { webhooks: [], canManage: false, switches: { incoming: true, outgoing: false }, outgoing: { hosts: [] } }],
    ["GET", /^\/auth\/account$/, () => ({ methods: { password: true, google: false }, hasPassword: true, google: null, reauth: "password", reauthUntil: null, passwordReset: false, twoFactor: data.d?.twoFactor ?? false })],
    ["PATCH", /^\/messages\/channels\/([^/]+)\/membership$/, (m, call) => {
      const found = view(m[1]!);
      const level = call.body.notify === "default" || call.body.notify === undefined ? (call.body.notify === "default" ? "mentions" : found?.you.notify ?? "mentions") : call.body.notify;
      return { notify: level, notifyIsDefault: call.body.notify === "default" || (call.body.notify === undefined && (found?.you.notifyIsDefault ?? true)), muted: call.body.muted ?? found?.you.muted ?? false, starred: call.body.starred ?? found?.you.starred ?? false };
    }]
  ];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = raw.replace(/^https?:\/\/[^/]+/, "").replace(/^\/api/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    const text = typeof init?.body === "string" ? init.body : "";
    const call: Call = { method, path, body: text ? JSON.parse(text) : null };
    calls.push(call);
    for (const [routeMethod, pattern, handler] of [...overrides, ...routes]) {
      if (routeMethod !== method) continue;
      const match = path.match(pattern);
      if (!match) continue;
      const result = await handler(match, call);
      const { status, body } = isAnswer(result) ? result : { status: 200, body: result };
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  restorers.push(() => { globalThis.fetch = original; });
  return {
    calls,
    data,
    /** A route answered by `handler` before the defaults (removed after the test). */
    override(method: string, pattern: RegExp, handler: Handler) { overrides.unshift([method, pattern, handler]); },
    clearOverrides() { overrides.length = 0; },
    callsTo: (method: string, pattern: RegExp) => calls.filter((call) => call.method === method && pattern.test(call.path))
  };
}

// ---------------------------------------------------------------- EventSource

export class FakeEventSource {
  static last: FakeEventSource | null = null;
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 1;
  private listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  constructor(readonly url: string) { FakeEventSource.last = this; }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: (event: MessageEvent) => void) { this.listeners.get(type)?.delete(listener); }
  close() { this.readyState = 2; }
  /** Delivers a frame (inside `act` from the test). */
  emit(type: string, data: unknown, id = 0) {
    for (const listener of this.listeners.get(type) ?? []) listener({ data: JSON.stringify(data), lastEventId: String(id) } as MessageEvent);
  }
}

// ---------------------------------------------------------------- environment

let restorers: Array<() => void> = [];
/** MSG-E: the paths the app asked the shell to open (`onOpenPath`: links to other modules, previews). */
export const openedPaths: string[] = [];
/** Undoes everything a test set up (fetch, EventSource, matchMedia, the store, storage). Safe to run twice. */
export function cleanupMessagesHarness() {
  for (const restore of restorers.reverse()) restore();
  restorers = [];
  openedPaths.length = 0;
  resetMessagesStoreForTests();
  resetMentionableCache();
  // Module-level state of the screen (Back targets) and the sidebar badge (live counts): each test starts clean.
  resetMessagesAppForTests();
  resetSidebarBadgeForTests();
  // MSG-D: card click states and the Integrations dialogs Forward would reopen.
  resetCardClicksForTests();
  resetIntegrationsForTests();
  // MSG-E fixes: the lazy parts' module-level state (failures, the notice's holder) starts clean; the
  // agents' first-use note ("Got it", per person in localStorage) goes with the storage below.
  resetLazyParts();
  try { localStorage.clear(); } catch { /* none */ }
}
/**
 * Each test file using the harness calls this once at its top. (bun binds a hook registered while a
 * shared module loads to the first test file that imports it, so a module-level `afterEach` here left
 * every later file in the same run without cleanup, and one file's leftovers broke the next.)
 */
export function useMessagesHarnessCleanup() { afterEach(cleanupMessagesHarness); }

/** Phone (≤ 760 px) and touch emulation, plus a fake EventSource and clipboard. */
export function emulate(options: { phone?: boolean; touch?: boolean } = {}) {
  const saved = { matchMedia: window.matchMedia, EventSource: (globalThis as any).EventSource, clipboard: Object.getOwnPropertyDescriptor(navigator, "clipboard") };
  window.matchMedia = ((query: string) => ({
    matches: (query.includes("max-width: 760px") && Boolean(options.phone)) || (query.includes("pointer: coarse") && Boolean(options.touch ?? options.phone)),
    media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false
  })) as typeof window.matchMedia;
  (globalThis as any).EventSource = FakeEventSource;
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  restorers.push(() => {
    window.matchMedia = saved.matchMedia;
    (globalThis as any).EventSource = saved.EventSource;
    if (saved.clipboard) Object.defineProperty(navigator, "clipboard", saved.clipboard);
    FakeEventSource.last = null;
  });
  return { copied };
}

// ---------------------------------------------------------------- the app

/** The app at a route that follows pushState/replaceState and popstate, as App.tsx does. */
function Harness({ role, initial, initialSearch = "" }: { role: Role; initial: string[]; initialSearch?: string }) {
  // The route as App.tsx keeps it: the module's segments and (the search page only) its query string.
  const [route, setRoute] = useState({ path: initial, search: initialSearch });
  useEffect(() => {
    const follow = () => setRoute(parseMessagesRoute(window.location.pathname.split("/").filter(Boolean).slice(1), window.location.search));
    let cancel = () => undefined as void;
    const onPop = (event: PopStateEvent) => {
      cancel();
      if (popStateClosedDialog(event)) { cancel = whenHistorySettled(follow); return; }
      follow();
    };
    window.addEventListener("popstate", onPop);
    return () => { cancel(); window.removeEventListener("popstate", onPop); };
  }, []);
  return <MessagesApp route={{ app: "messages", path: route.path, search: route.search }} userId={ME.id} displayName={ME.name} role={role}
    navigate={(target, options) => {
      const next = (target as { path: string[] }).path;
      const search = (target as { search?: string }).search ?? "";
      // As App.tsx's writeHistory: entries carry their depth; a push from a dialog's sentinel takes its place.
      const current: unknown = window.history.state;
      const depth = readHistoryDepth(current);
      if (options?.replace || takeDialogSentinelEntry(current)) window.history.replaceState(withHistoryDepth({}, depth), "", formatMessagesPath(next, search));
      else window.history.pushState(withHistoryDepth({}, depth + 1), "", formatMessagesPath(next, search));
      setRoute({ path: next, search: next[0] === "search" ? search : "" });
    }}
    onOpenPath={(path) => { openedPaths.push(path); }} flash={() => undefined} onHome={() => undefined} onSettings={() => undefined} onSignOut={() => undefined} />;
}

export async function mountMessages(options: { role?: Role; path?: string[]; search?: string } = {}): Promise<Rendered> {
  const path = options.path ?? [];
  window.history.pushState(null, "", formatMessagesPath(path, options.search ?? ""));
  return render(<Harness role={options.role ?? "admin"} initial={path} initialSearch={options.search ?? ""} />);
}

/** Lets timers (the 150 ms skeleton, debounces) run, inside act. */
export async function wait(ms: number) {
  const { act } = await import("react");
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

/** A key press on an element (React reads keydown from the native event). */
export async function key(element: Element, init: KeyboardEventInit & { keyCode?: number }) {
  const { act } = await import("react");
  await act(async () => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
    if (init.keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: init.keyCode });
    if (init.isComposing) Object.defineProperty(event, "isComposing", { value: true });
    element.dispatchEvent(event);
  });
  await wait(0);
}

/** Types into a textarea or input the way React sees it (value setter + input event). */
export async function typeInto(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const { act } = await import("react");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await wait(0);
}

/**
 * The browser's Back or Forward (tests/historyStackClient.test.tsx's helper): waits on the popstate
 * events themselves, then for as long as the app keeps stepping (a dialog's sentinel), until quiet.
 */
export async function browser(view: Rendered, move: "back" | "forward") {
  const { act } = await import("react");
  let pops = 0;
  let popped: () => void = () => undefined;
  const onPop = () => { pops += 1; popped(); };
  const nextPop = (ms: number) => new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    popped = () => { clearTimeout(timer); resolve(true); };
  });
  window.addEventListener("popstate", onPop);
  try {
    await act(async () => {
      const first = nextPop(1000);
      if (move === "back") window.history.back();
      else window.history.forward();
      if (!(await first) && pops === 0) return;
      while (await nextPop(30)) { /* another step */ }
    });
    await act(async () => { await Bun.sleep(0); });
  } finally {
    window.removeEventListener("popstate", onPop);
  }
  await view.waitFor(() => true);
}
