import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { Archive, ArchiveRestore, Ban, Bell, BellOff, BellRing, ChevronLeft, CircleAlert, Hash, LogIn, Lock, PanelLeftOpen, Pin, Plus, Send, Upload, Users, WifiOff, X } from "lucide-react";
import { defaultNotifyLevel, isDmKind, type BrowseChannel, type ChannelSummary, type ChannelView, type MembershipPatch, type MessageView } from "../../shared/messages";
import type { WorkspaceAppProps } from "../workspaceModules/types";
import type { Route } from "../router";
import { PageHeader } from "../shell/PageHeader";
import { EmptyState } from "../ui/EmptyState";
import { notify } from "../ui/notify";
import { useConfirm } from "../ui/useConfirm";
import { useIsPhone } from "../ui/Listbox";
import { HistoryDialogReopen, useHistoryDialogGuard } from "../ui/useHistoryDialogGuard";
import { editIsBackTarget } from "./editDraftModel";
import { selfAvatarNow } from "../ui/selfAvatar";
import { toggleAggregate } from "../tasks/reactionsModel";
import type { RenderContext } from "../chat/markdown/render";
import { ChannelList, DmAvatar, type ListView } from "./ChannelList";
import { Composer } from "./Composer";
import { emojiLoading, forgetEditDrafts, forgetStandIns, FullReactionPicker, keepEditDraft, RowActionsContext, MessageRow, ROW_NOTE_EVENT, ROW_REACT_EVENT, type RowActions } from "./MessageRow";
import { dragHasFiles, useFileDrop } from "../ui/attachments/useFileDrop";
import { BellMenu } from "./ChannelSettings";
import type { SettingsState } from "./settingsModel";
import { anyForwardTarget, forwardedText } from "./forwardModel";
import type { ConvertKind } from "./ChannelDialogs";
import { LAYER } from "./layers";
import { useLayerOpener, whenHistorySettled } from "../historyDialogs";
import { ChannelIntro, Timeline } from "./Timeline";
import { addMembers, failureText, errorStatus } from "./api";
import { absoluteHref, channelSegment, formatMessagesPath, malformedThreadId, messagesRoute, parseMessagesRoute, phonePane, threadPathIn, threadPlace, type MessagesRoute } from "./routeModel";
import { messagesStoreFor, useMessagesState, type MessagesStore } from "./store";
import { adjacentChannel, channelIdForShortId, emptyThread, lastOwnEditable, nextUnreadChannel, type ThreadCache } from "./storeModel";
import { composerPlaceholder, conversationOrder, conversationTitle, DM_LAYER, dmBot, dmIntroText, isSelfDm } from "./dmModel";
import { authorActivity, channelMentionRule, plainMentions } from "../ui/mentions/mentionTokensModel";
import { agentsHint } from "../ui/mentions/mentionTokensModel";
import { mentionsRowCount, threadActivityMark, threadLiveKey, threadReadDue, threadsUnreadCount } from "./viewsModel";
import type { ViewShared } from "./Views";
import { firstUnreadSeq, repliesLabel, type PendingMessage } from "./timelineModel";
import { asksChannelMention, channelKeysAllowed, channelMentionQuestion, forwardNoteAsks, holdsAnyChannelMention, holdsStoredChannelMention, mayHoldStoredChannelMention, lastChannelKey, navigationKeyAction, readDraft, sendableText, writeDraft, type ComposerAction } from "./composerModel";
import { useMessageStream, type StreamState } from "./useMessageStream";
import { beginSwitch, endSwitch } from "./perf";
import { cardBlockedReason } from "./cardActionsModel";
import { BlockCard, setCardUser, useCardsHeld } from "./cardHost";
import { outgoingBannerText, showsOutgoingBanner } from "./bannerModel";
import { keepPane, prunePanes, type KeptPane } from "./layoutModel";
import type { MessagesState } from "./storeModel";
import { unreadCountsOf } from "./badgeModel";
import { forgetLiveUnread, publishLiveUnread } from "./sidebarBadge";
import { claimMentionCaches, useComposerSuggest } from "./useComposerMentions";
import { claimLocalPreviews, dropRefusal } from "./attachModel";
import { lazyPart, onIntent, startWarming, warmLater } from "./lazyPart";
import "../files/files.css";
import "./messages.css";

/** MSG-C dialogs (forward, conversions), loaded when first opened (the chunk budget, §5.7). */
// MSG-E (D1588): each loads through `lazyPart`: a failed load says so in its place, with Retry.
const ForwardDialog = lazyPart("channeldialogs", () => import("./ChannelDialogs").then((module) => module.ForwardDialog), true);
const ConvertDialog = lazyPart("channeldialogs", () => import("./ChannelDialogs").then((module) => module.ConvertDialog), true);
// MSG-D: a conversation's details and the "New message" picker load when first opened (the main chunk keeps its 60 KB budget).
/** MSG-F: a Threads card with nothing on its way (one stable empty list). */
const NO_PENDING: readonly PendingMessage[] = [];
const loadDetails = () => import("./DetailsSheet");
const DetailsSheet = lazyPart("detailssheet", () => loadDetails().then((module) => module.DetailsSheet), true);
const DmPeopleSheet = lazyPart("detailssheet", () => loadDetails().then((module) => module.DmPeopleSheet), true);
const DmPicker = lazyPart("dmpicker", () => import("./DmPicker").then((module) => module.DmPicker), true);
/** The Threads, Mentions and Search views (their own routes), loaded on first use and fetched once the list is ready. */
// MSG-I (D1617): with the card code alongside (its preload never rejects), so a card on a view paints with it.
const loadViews = () => Promise.all([import("./Views"), BlockCard.preload()]).then(([module]) => module);
const ThreadsView = lazyPart("views", () => loadViews().then((module) => module.ThreadsView), { wait: () => <ViewFallback /> });
const MentionsView = lazyPart("views", () => loadViews().then((module) => module.MentionsView), { wait: () => <ViewFallback /> });
const SearchView = lazyPart("views", () => loadViews().then((module) => module.SearchView), { wait: () => <ViewFallback /> });
/** MSG-E closing (the chunk budget): the Pins pane travels in the views' chunk (fetched ahead the same way); its host reads the store. */
const PinsPane = lazyPart("views", () => loadViews().then((module) => module.PinsPane));
function PinsHost(props: Omit<ComponentProps<typeof PinsPane>, "pins">) {
  const pins = useMessagesState(props.store, (state) => state.pins?.[props.channel.id] ?? null);
  return <PinsPane {...props} pins={pins} />;
}
/** MSG-E (the chunk budget): Browse, New channel and the phone's action sheet load with Messages but outside its chunk. */
const loadSheets = () => import("./Sheets");
const BrowseSheet = lazyPart("sheets", () => loadSheets().then((module) => module.BrowseSheet), true);
const CreateChannelDialog = lazyPart("sheets", () => loadSheets().then((module) => module.CreateChannelDialog), true);
const ActionSheet = lazyPart("sheets", () => loadSheets().then((module) => module.ActionSheet), true);
const ExternalLinkSheet = lazyPart("sheets", () => loadSheets().then((module) => module.ExternalLinkSheet), true);
const RowSettingsSheet = lazyPart("sheets", () => loadSheets().then((module) => module.RowSettingsSheet), true);
warmLater(ActionSheet.preload, ExternalLinkSheet.preload, RowSettingsSheet.preload, ThreadsView.preload, MentionsView.preload, SearchView.preload, PinsPane.preload);
onIntent("row", ActionSheet.preload, ExternalLinkSheet.preload);

/**
 * Messages (docs/plan/MESSAGES.md §5.6, §7.1, D1514–D1518, D1534, D1535): channels | timeline | thread.
 * Three panes on a wide screen; when they do not fit, the channel column collapses while a thread is
 * open, and below that the thread replaces the timeline (layoutModel.ts; the CSS container queries);
 * nothing is ever painted under another pane. At 760 px and below one pane at a time, each a real
 * route so Back and Forward unwind thread → channel → list. The three most recent channel panes stay
 * mounted (hidden ones inert), so switching back is a visibility flip. Every access-dependent control
 * follows `ChannelView.you` (D1508).
 */

const NON_MEMBER_POLL_MS = 15_000;
/** A drag of files the panes did not take: caught, so the browser does not navigate to the file. */
const catchFileDrag = (event: { dataTransfer: Pick<DataTransfer, "types"> | null; preventDefault: () => void }) => { if (dragHasFiles(event)) event.preventDefault(); };
const FLASH_MS = 1600;

/** A kept pane can be shown again while its channel is still yours to read (cached, not dropped, A2). */
const paneAlive = (state: MessagesState, shortId: string) => {
  const id = channelIdForShortId(state, shortId);
  return Boolean(id && state.caches[id]?.loaded);
};
const sameRoute = (left: ChannelRoute, right: ChannelRoute) => left.segment === right.segment && left.threadId === right.threadId && left.messageId === right.messageId;

const readLast = (userId: string) => { try { return localStorage.getItem(lastChannelKey(userId)); } catch { return null; } };
const writeLast = (userId: string, shortId: string) => { try { localStorage.setItem(lastChannelKey(userId), shortId); } catch { /* storage refused */ } };

type Shared = {
  store: MessagesStore;
  me: string;
  phone: boolean;
  context: RenderContext;
  go: (path: string[], options?: { replace?: boolean; search?: string }) => void;
  confirm: ReturnType<typeof useConfirm>["ask"];
  openActionSheet: (sheet: SheetState) => void;
  navigateChannels: (action: ComposerAction) => void;
  streamState: StreamState;
  /** MSG-C (D1554): the forward dialog for a message. */
  openForward: (message: MessageView, inThread: boolean) => void;
  openHref: (href: string) => void;
  /** Your team role (what the attach refusals name: "Guests can't attach files."). */
  role: string;
};

type SheetState = { message: MessageView; inThread: boolean; canPost: boolean; canManage: boolean; channel: ChannelView; viaLongPress?: boolean };

/** Your settings in a conversation as the bell and the row menus read them. */
const settingsOf = (kind: ChannelSummary["kind"], you: { notify?: SettingsState["notify"] | null; notifyIsDefault?: boolean; muted?: boolean; starred?: boolean }): SettingsState =>
  ({ kind, notify: you.notify ?? defaultNotifyLevel(kind), notifyIsDefault: you.notifyIsDefault ?? true, muted: Boolean(you.muted), starred: Boolean(you.starred) });

export default function MessagesApp(props: WorkspaceAppProps) {
  const me = useMemo(() => ({ id: props.userId, name: props.displayName, avatarUrl: selfAvatarNow(), kind: "person" as const }), [props.userId, props.displayName]);
  const store = messagesStoreFor(me);
  // B8: per-person caches outside the store (the @ list, mention pictures, the badge's last counts) start empty for someone else.
  claimMentionCaches(me.id);
  claimLocalPreviews(me.id);
  forgetLiveUnread(me.id);
  // MSG-D (D1578, review B6): card click states and "You chose" lines are this person's; a card whose
  // button answered 404 (replaced since drawn) is fetched again so the current one shows.
  useEffect(() => { setCardUser(me.id); }, [me.id]);
  useEffect(() => {
    const stale = (event: Event) => { const id = (event as CustomEvent<{ messageId?: string }>).detail?.messageId; if (id) store.refreshMessage(id); };
    window.addEventListener("msg:card-stale", stale);
    return () => window.removeEventListener("msg:card-stale", stale);
  }, [store]);
  const route = messagesRoute(props.route.path, props.route.search);
  const phone = useIsPhone();
  const channels = useMessagesState(store, (state) => state.channels);
  const ready = useMessagesState(store, (state) => state.ready);
  const threadsCount = useMessagesState(store, (state) => threadsUnreadCount(state.threadBadges ?? {}, state.threadsBase));
  const [bootError, setBootError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [dmPicking, setDmPicking] = useState(false);
  const [externalLink, setExternalLink] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  /** The phone's "More emoji" from the action sheet: the full picker as a sheet for this message (D1542). */
  const [fullPick, setFullPick] = useState<{ message: MessageView; inThread: boolean } | null>(null);
  /** MSG-C: the forward dialog (D1554) and a phone list row's settings sheet (D1557). */
  const [forwarding, setForwarding] = useState<{ message: MessageView; inThread: boolean } | null>(null);
  const [rowSheet, setRowSheet] = useState<ChannelSummary | null>(null);
  const confirm = useConfirm();
  const navigateRef = useRef(props.navigate);
  navigateRef.current = props.navigate;
  const openPathRef = useRef(props.onOpenPath);
  openPathRef.current = props.onOpenPath;

  const go = useCallback((path: string[], options: { replace?: boolean; search?: string } = {}) => {
    const from = window.location.pathname;
    const to = formatMessagesPath(path);
    if (!options.replace) cameFrom.set(to, from);
    navigateRef.current({ app: "messages", path, search: path[0] === "search" ? options.search ?? "" : "" } as Route, { replace: options.replace });
  }, []);
  /** A Messages link (a permalink, a thread) as a new entry; anything else through the app. */
  const openHref = useCallback((href: string) => {
    const url = new URL(href, window.location.origin);
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] !== "messages") { openPathRef.current(href); return; }
    const part = parseMessagesRoute(segments.slice(1), url.search);
    go(part.path, { search: part.search });
  }, [go]);

  const bootstrap = useCallback(() => {
    setBootError(null);
    store.bootstrap().catch((reason) => { if (!store.state.ready) setBootError(failureText(reason, "Could not load your channels")); });
  }, [store]);
  useEffect(() => { bootstrap(); }, [bootstrap]);

  // A stream reset, a reconnect after a gap, or polling: refetch the list and revalidate what is open.
  const activeRef = useRef<string | null>(null);
  const onReset = useCallback(() => {
    store.markAllStale();
    void store.bootstrap().catch(() => undefined);
    const active = activeRef.current;
    if (active) void store.revalidate(active).catch(() => undefined);
  }, [store]);
  // MSG-F (T809): who may be mentioned changed somewhere: the open conversation asks again whether agents are offered here.
  const onMentionables = useCallback(() => { const active = activeRef.current; if (active) void store.loadChannel(active).catch(() => undefined); }, [store]);
  const streamState = useMessageStream(store, ready, onReset, onMentionables);

  // D1536: the sidebar's badge follows the live list while Messages is on screen (it polls elsewhere).
  useEffect(() => { if (ready) publishLiveUnread(unreadCountsOf(channels), me.id); }, [ready, channels, me.id]);
  useEffect(() => () => publishLiveUnread(null), []);

  const context = useMemo<RenderContext>(() => ({
    onExternalLink: (href) => setExternalLink(href),
    onNookLink: (path) => openPathRef.current(path),
    images: { mode: "public" }
  }), []);

  const activeShortId = route.view === "channel" ? route.shortId : null;
  const activeId = useMessagesState(store, (state) => activeShortId ? channelIdForShortId(state, activeShortId) : null);
  activeRef.current = activeId;
  // A public channel you are previewing gets a temporary row in the list while it is open (Slack).
  const previewView = useMessagesState(store, (state) => activeId && !state.channels.some((item) => item.id === activeId) ? state.caches[activeId]?.view ?? null : null);
  // (Only a public channel: a DM you closed is still yours and opens without a temporary row.)
  // An archived channel open from Browse › Archived gets the same temporary row (D1556), with the archive icon.
  const preview = useMemo(() => previewView && ((previewView.you.role === null && previewView.kind === "public") || (previewView.archivedAt && !isDmKind(previewView.kind)))
    ? { id: previewView.id, shortId: previewView.shortId, kind: previewView.kind, name: previewView.name, href: previewView.href, archived: Boolean(previewView.archivedAt) } : null,
    [previewView?.id, previewView?.shortId, previewView?.kind, previewView?.name, previewView?.href, previewView?.you.role, previewView?.archivedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const openChannel = useCallback((channel: { shortId: string; name: string; id: string; kind?: string }) => {
    beginSwitch(Boolean(store.state.caches[channel.id]?.loaded));
    go([channelSegment(channel)]);
  }, [go, store]);

  // A computer opens a channel at /messages (the last one, else the first): there is nothing else to show.
  useEffect(() => {
    if (route.view !== "home" || phone || !ready || !channels.length) return;
    const last = readLast(me.id);
    const target = channels.find((item) => item.shortId === last) ?? channels[0]!;
    go([channelSegment(target)], { replace: true });
  }, [route.view, phone, ready, channels, go, me.id]);
  useEffect(() => { if (activeShortId) writeLast(me.id, activeShortId); }, [activeShortId, me.id]);

  // Alt+↑/↓ (channels) and Alt+Shift+↑/↓ (unread) anywhere in Messages.
  const navigateChannels = useCallback((action: ComposerAction) => {
    // The list's order: channels, then DMs (newest first).
    const list = conversationOrder(store.state.channels);
    const target = action === "channel-prev" ? adjacentChannel(list, activeRef.current, -1)
      : action === "channel-next" ? adjacentChannel(list, activeRef.current, 1)
        : action === "unread-prev" ? nextUnreadChannel(list, activeRef.current, -1)
          : action === "unread-next" ? nextUnreadChannel(list, activeRef.current, 1) : null;
    if (target) openChannel(target);
  }, [openChannel, store]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector(".file-dialog")) return;
      const action = navigationKeyAction(event);
      if (!action || !channelKeysAllowed(event.target as HTMLElement | null)) return;
      event.preventDefault();
      navigateChannels(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigateChannels]);

  // Search (D1541): "/" outside a text field, or Ctrl/⌘+Shift+F anywhere in Messages. Ctrl/⌘+F stays the
  // browser's own find (Slack's desktop app takes it; a web page should not).
  const openSearch = useCallback(() => {
    if (window.location.pathname === "/messages/search") { document.querySelector<HTMLInputElement>(".msg-search-field input")?.focus(); return; }
    go(["search"]);
  }, [go]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || document.querySelector(".file-dialog, .palette-layer")) return;
      const target = event.target as HTMLElement | null;
      const typing = Boolean(target?.closest("input, textarea, select, [contenteditable='true']"));
      const slash = event.key === "/" && !typing && !event.ctrlKey && !event.metaKey && !event.altKey;
      const chord = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f";
      if (!slash && !chord) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  // The views' code arrives while the list is idle, so opening one never waits for it.
  useEffect(() => {
    if (!ready) return undefined;
    // H1 (D1604): the parts a click or a key opens are fetched at idle from here (lazyPart's warmLater).
    const frame = window.requestAnimationFrame(() => startWarming());
    return () => window.cancelAnimationFrame(frame);
  }, [ready]);
  // The Threads row's count: the bootstrap's exact number (MSG-F), moved by the threads the first page and frames make known (D1540).
  useEffect(() => { if (ready) void store.loadThreadBadges().catch(() => undefined); }, [ready, store]);

  // D1534: the three most recently used channel panes stay mounted (per person: a new sign-in starts empty).
  const [kept, setKept] = useState<{ me: string; panes: KeptPane<ChannelRoute>[] }>({ me: me.id, panes: [] });
  let panes = kept.me === me.id ? kept.panes : [];
  if (route.view === "channel" && !(bootError && !ready)) panes = keepPane(panes, route.shortId, route, sameRoute);
  const aliveKey = useMessagesState(store, (state) => panes.filter((pane) => paneAlive(state, pane.shortId)).map((pane) => pane.shortId).join(" "));
  panes = prunePanes(panes, activeShortId, (shortId) => aliveKey.split(" ").includes(shortId));
  if (panes !== kept.panes || kept.me !== me.id) setKept({ me: me.id, panes });

  const openForward = useCallback((message: MessageView, inThread: boolean) => setForwarding({ message, inThread }), []);
  const shared: Shared = useMemo(() => ({ store, me: me.id, phone, context, go, confirm: confirm.ask, openActionSheet: setSheet, navigateChannels, streamState, openForward, openHref, role: props.role }),
    [store, me.id, phone, context, go, confirm.ask, navigateChannels, streamState, openForward, openHref, props.role]);

  const canCreate = props.role === "admin" || props.role === "member";
  // Browse reloads when one of your conversations is created or changes (its revision; review C).
  const browseVersion = useMemo(() => channels.reduce((sum, channel) => sum + (channel.revision ?? 0) + (channel.kind === "public" ? 1 : 0), channels.length * 1000), [channels]);
  const canBrowse = props.role !== "guest";
  const pane = phonePane(route);
  const threadOpen = route.view === "channel" && (route.threadId !== null || route.panel === "pins");

  const reopenBrowse = useCallback(() => setBrowsing(true), []);
  const reopenCreate = useCallback(() => setCreating(true), []);
  // Forward onto a sheet Back closed after the page moved on (H3): open it again from what it names.
  useLayerOpener(LAYER.browse, reopenBrowse);
  useLayerOpener(LAYER.create, reopenCreate);
  useLayerOpener(LAYER.action, (arg) => {
    const [id, flag] = arg.split(".");
    const message = id ? findMessage(store, id) : null;
    const channel = message ? store.state.caches[message.channelId]?.view ?? null : null;
    if (message && channel) setSheet({ message, channel, inThread: flag === "t", canPost: channel.you.canPost, canManage: channel.you.canManage });
  });
  // Forward onto the "More emoji" sheet (390) or the forward dialog after Back closed it (D1562 leftover; H3).
  useLayerOpener(LAYER.emoji, (arg) => {
    const [id, flag] = arg.split(".");
    const message = id ? findMessage(store, id) : null;
    if (message) setFullPick({ message, inThread: flag === "t" });
  });
  useLayerOpener(LAYER.forward, (id) => {
    const message = findMessage(store, id);
    if (message) setForwarding({ message, inThread: false });
  });
  useLayerOpener(LAYER.rowMenu, (id) => {
    const summary = store.state.channels.find((item) => item.id === id);
    if (summary) setRowSheet(summary);
  });
  const changeSettings = useCallback((channel: Pick<ChannelSummary, "id">, patch: MembershipPatch) => store.setMembership(channel.id, patch), [store]);
  const join = async (channel: BrowseChannel) => {
    const view = await store.join(channel.id);
    setBrowsing(false);
    window.setTimeout(() => openChannel(view), 0);
  };

  const hide = useCallback(async (channel: Pick<ChannelSummary, "id" | "shortId">) => {
    await store.hide(channel.id);
    // Closing the conversation on screen goes back to the list (a computer then opens the first channel).
    if (activeRef.current === channel.id) go([], { replace: true });
  }, [store, go]);
  const openDm = useCallback(async (userIds: string[]) => {
    const channel = await store.openDm(userIds);
    setDmPicking(false);
    window.setTimeout(() => openChannel(channel), 0);
    return channel;
  }, [store, openChannel]);
  const reopenDm = useCallback(() => setDmPicking(true), []);
  useLayerOpener(DM_LAYER, reopenDm);

  const viewShared = useMemo<ViewShared>(() => ({
    me: me.id, phone, context, channels, openHref, go,
    onBack: () => backTo({ go } as Shared, []),
    onThreadsSeen: (threads) => store.trackThreads(threads),
    confirm: confirm.ask,
    // MSG-E (D1588): the views' copies follow frames (a bot's card update, an agent's answer).
    useLive: (messageId: string) => useMessagesState(store, (state) => state.live?.[messageId] ?? null),
    // MSG-E fixes (C): a Threads card's new replies (a stable key, then the copies it names).
    useThreadLive: (rootId: string) => {
      const key = useMessagesState(store, (state) => threadLiveKey(state.live, rootId));
      return useMemo(() => key ? key.split(" ").flatMap((id) => store.state.live?.[id] ?? []) : [], [key]);
    },
    // MSG-F: quick reply on a Threads card, with the store's pending rows and the composer's lists.
    quickReply: {
      useSuggest: useComposerSuggest,
      prepare: (text, stored) => { const typed = sendableText(text); return typed === null ? null : sendableText(stored(typed)); },
      send: (thread, markdown) => store.replyFromCard(thread.channel.id, thread.root.id, markdown).clientId,
      // MSG-I review (D1618): an `@channel` for the thread's own large conversation asks first, as in the composer.
      askChannel: (thread, texts, opener) => {
        if (!texts.some((text) => text.includes("@channel") || mayHoldStoredChannelMention(text))) return true;
        return (async () => {
          const view = store.state.caches[thread.channel.id]?.view ?? await store.loadChannel(thread.channel.id).catch(() => null);
          // MSG-J review (D1621): a view that cannot load is never a yes: an @channel for this conversation asks, with no count.
          if (!view) {
            if (!texts.some((text) => holdsAnyChannelMention(text, thread.channel.id))) return true;
            const where = isDmKind(thread.channel.kind) ? conversationTitle(thread.channel, me.id) : `#${thread.channel.name}`;
            return askChannelMention({ confirm: confirm.ask }, where)(null, opener);
          }
          const rule = channelMentionRule(view);
          if (!texts.some((text) => asksChannelMention(text, rule, view.id))) return true;
          return askChannelMention({ confirm: confirm.ask }, channelWhere(view, me.id))(rule.reach, opener);
        })();
      },
      retry: (clientId) => store.retry(clientId),
      discard: (clientId) => store.discard(clientId),
      usePending: (rootId) => useMessagesState(store, (state) => state.threads[rootId]?.pending ?? NO_PENDING),
      draft: { read: (scope) => readDraft(scope), write: (scope, text) => writeDraft(scope, text) }
    }
  }), [me.id, phone, context, channels, openHref, go, store, confirm.ask]);
  const listView: ListView = route.view === "threads" || route.view === "mentions" || route.view === "search" ? route.view : null;

  let content;
  if (bootError && !ready) {
    content = <section className="msg-channel-pane msg-state-pane"><div className="msg-state">
      <EmptyState icon={CircleAlert} title="Messages could not load" action={{ label: "Retry", onClick: bootstrap }}>{bootError}</EmptyState>
    </div></section>;
  } else if (route.view === "channel") {
    content = null;
  } else if (route.view === "threads") {
    content = <ThreadsView shared={viewShared} active />;
  } else if (route.view === "mentions") {
    content = <MentionsView shared={viewShared} active />;
  } else if (route.view === "search") {
    content = <SearchView shared={viewShared} active query={route.query} />;
  } else {
    content = <section className="msg-channel-pane msg-state-pane" aria-label="Messages">
      {ready && !channels.length && <div className="msg-state">
        <EmptyState icon={Hash} title="Welcome to Messages"
          action={canCreate ? { label: "Create channel", icon: Plus, onClick: () => setCreating(true) } : canBrowse ? { label: "Browse channels", onClick: () => setBrowsing(true) } : undefined}>
          {canCreate ? "Channels keep a team's conversations in one place. Create the first one, or browse the public ones." : canBrowse ? "Join a public channel to start talking with your team." : "When someone adds you to a channel, it shows here."}
        </EmptyState>
      </div>}
    </section>;
  }

  // Review C B8: a file dragged anywhere in Messages (the list, a state pane) is never opened by the browser in place of the app.
  return <main className={`app-page msg-app${threadOpen ? " msg-thread-open" : ""}`} data-pane={pane} onDragOver={catchFileDrag} onDrop={catchFileDrag}>
    <PageHeader title="Messages" />
    <div className="msg-layout">
      <aside className="msg-list-pane">
        <ChannelList channels={channels} preview={preview} activeId={activeId} view={listView} me={me.id} ready={ready} failed={Boolean(bootError)} canBrowse={canBrowse} canCreate={canCreate} emptyAction={phone || route.view !== "home"}
          threadsCount={threadsCount} mentionsCount={mentionsRowCount(channels)}
          onOpen={openChannel} onBrowse={() => setBrowsing(true)} onCreate={() => setCreating(true)}
          onThreads={() => go(["threads"])} onMentions={() => go(["mentions"])} onSearch={openSearch} onNewMessage={() => setDmPicking(true)}
          onHide={(channel) => { void hide(channel).catch((reason) => notify.error(failureText(reason, "Could not close the conversation"))); }}
          onSettings={(channel, patch) => { changeSettings(channel, patch).catch((reason) => notify.error(failureText(reason, "Could not change it"))); }}
          onRowSheet={phone ? setRowSheet : undefined} />
      </aside>
      {content}
      {/* In the order they were first opened: a pane never moves in the DOM (that would lose its scroll). */}
      {!(bootError && !ready) && panes.map((pane) => <ChannelPane key={pane.shortId} shared={shared} active={pane.shortId === activeShortId}
        route={pane.shortId === activeShortId && route.view === "channel" ? route : pane.route} />)}
    </div>
    {/* Each layer is reopened by Forward after Back closed it (the history stays symmetric). */}
    {browsing && <HistoryDialogReopen.Provider value={reopenBrowse}><Suspense fallback={null}><BrowseSheet version={browseVersion} onClose={() => setBrowsing(false)} onJoin={join} onOpen={(channel) => { setBrowsing(false); window.setTimeout(() => openChannel(channel), 0); }} /></Suspense></HistoryDialogReopen.Provider>}
    {creating && <HistoryDialogReopen.Provider value={reopenCreate}><Suspense fallback={null}><CreateChannelDialog onClose={() => setCreating(false)} onCreate={async (input) => {
      const channel = await store.create(input);
      setCreating(false);
      window.setTimeout(() => openChannel(channel), 0);
    }} /></Suspense></HistoryDialogReopen.Provider>}
    {sheet && <HistoryDialogReopen.Provider value={() => setSheet(sheet)}><Suspense fallback={null}><ActionSheet message={findMessage(store, sheet.message.id) ?? sheet.message} me={me.id} canPost={sheet.canPost} canManage={sheet.canManage} inThread={sheet.inThread} viaLongPress={sheet.viaLongPress} onClose={() => setSheet(null)}
      {...sheetActions(shared, sheet)} onMoreReactions={sheet.canPost ? () => setFullPick({ message: sheet.message, inThread: sheet.inThread }) : undefined} /></Suspense></HistoryDialogReopen.Provider>}
    {fullPick && <PhoneReactionSheet key={fullPick.message.id} layerKey={`${LAYER.emoji}:${fullPick.message.id}${fullPick.inThread ? ".t" : ""}`} reopen={() => setFullPick(fullPick)}
      onClose={() => setFullPick(null)} onPick={(key) => reactInRow(fullPick.message, key, fullPick.inThread)}
      onWaiting={(waiting) => window.dispatchEvent(new CustomEvent(ROW_REACT_EVENT, { detail: { id: fullPick.message.id, waiting, inThread: fullPick.inThread } }))}
      onFail={(error) => window.dispatchEvent(new CustomEvent(ROW_REACT_EVENT, { detail: { id: fullPick.message.id, error, inThread: fullPick.inThread } }))} />}
    {forwarding && <HistoryDialogReopen.Provider value={() => setForwarding(forwarding)}><Suspense fallback={null}>
      <ForwardDialog message={findMessage(store, forwarding.message.id) ?? forwarding.message} channels={channels} me={me.id} onClose={() => setForwarding(null)}
        onForward={async (targets, comment, confirmFiles) => {
          const result = await store.forward(forwarding.message.id, targets.map((target) => target.id), comment, confirmFiles);
          setForwarding(null);
          // A quiet note under the message, with "View" on the first new one (no toast over the composer).
          const first = result.messages[0];
          window.setTimeout(() => window.dispatchEvent(new CustomEvent(ROW_NOTE_EVENT, { detail: { id: forwarding.message.id, inThread: forwarding.inThread, text: forwardedText(targets.map((target) => target.label)), href: first?.href } })), 0);
        }}
        askChannel={async (targets, comment, opener) => {
          // MSG-J (D1620): each target whose own stored @channel the note holds, and that is large, asks in turn.
          for (const target of targets) {
            if (!holdsStoredChannelMention(comment, target.id)) continue;
            const view = store.state.caches[target.id]?.view ?? await store.loadChannel(target.id).catch(() => null);
            // MSG-J review (D1621): a view that cannot load is never a yes: ask with no count.
            if (!view) { if (!await askChannelMention({ confirm: confirm.ask }, target.label)(null, opener)) return false; continue; }
            const rule = channelMentionRule(view);
            if (forwardNoteAsks(comment, rule, view.id) && !await askChannelMention({ confirm: confirm.ask }, channelWhere(view, me.id))(rule.reach, opener)) return false;
          }
          return true;
        }} />
    </Suspense></HistoryDialogReopen.Provider>}
    {rowSheet && <HistoryDialogReopen.Provider value={() => setRowSheet(rowSheet)}>
      <Suspense fallback={null}><RowSettingsSheet id={rowSheet.id} name={isDmKind(rowSheet.kind) ? conversationTitle(rowSheet, me.id) : `#${rowSheet.name}`}
        state={settingsOf(rowSheet.kind, channels.find((item) => item.id === rowSheet.id) ?? rowSheet)} onChange={(patch) => changeSettings(rowSheet, patch)} onClose={() => setRowSheet(null)} /></Suspense>
    </HistoryDialogReopen.Provider>}
    {dmPicking && <HistoryDialogReopen.Provider value={reopenDm}><Suspense fallback={null}><DmPicker me={me.id} onClose={() => setDmPicking(false)} onOpen={openDm} /></Suspense></HistoryDialogReopen.Provider>}
    {externalLink && <Suspense fallback={null}><ExternalLinkSheet href={externalLink} onClose={() => setExternalLink(null)} onCopy={(href) => copy(href, "Link copied")} /></Suspense>}
    {confirm.confirmElement}
  </main>;
}

// ---------------------------------------------------------------- row actions

type Editing = { id: string | null; set: (id: string | null) => void };

/** The handlers every row of one pane shares (stable while the pane's access stays the same). */
function useRowActionsValue(shared: Shared, channel: ChannelView | null, options: { inThread: boolean; editing: Editing; setPicking: (id: string | null) => void; onMarkedUnread?: () => void; onRefocus?: () => void }): RowActions | null {
  const { store } = shared;
  const latest = useRef(options);
  latest.current = options;
  const canPost = Boolean(channel?.you.canPost);
  const canManage = Boolean(channel?.you.canManage);
  const canAddPeople = Boolean(channel?.you.canAddPeople);
  const canMentionChannel = Boolean(channel?.you.canMentionChannel);
  const canPin = Boolean(channel?.you.canPin);
  const cardBlocked = channel ? cardBlockedReason({ archived: Boolean(channel.archivedAt), member: channel.you.role !== null || isDmKind(channel.kind), canPost: channel.you.canPost }) : null;
  const member = Boolean(channel && channel.you.role !== null && channel.you.lastReadSeq !== null) || Boolean(channel && isDmKind(channel.kind));
  const dm = channel ? isDmKind(channel.kind) : false;
  const segment = channel ? channelSegment(channel) : "";
  const channelId = channel?.id ?? "";
  const rule = channel ? channelMentionRule(channel) : null;
  const ruleKey = rule ? `${rule.allowed}:${rule.reach}` : "";
  const name = channel ? channelWhere(channel, shared.me) : "";
  return useMemo(() => channel === null ? null : ({
    me: shared.me,
    context: shared.context,
    canPost,
    canManage,
    inThread: options.inThread,
    onOpenThread: (message) => shared.go([segment, "t", message.threadRootId ?? message.id]),
    onStartEdit: (message) => { latest.current.setPicking(null); latest.current.editing.set(message.id); },
    onCancelEdit: () => { latest.current.editing.set(null); latest.current.onRefocus?.(); },
    onSaveEdit: (message, markdown, removeFileIds = []) => {
      latest.current.editing.set(null);
      latest.current.onRefocus?.();
      store.edit(message, markdown, removeFileIds).catch((reason) => {
        // Nothing typed is lost: the editor opens again with the edit, and says why in it (a 429 says how long to wait).
        keepEditDraft(message.id, markdown, failureText(reason, "Could not save the edit"), removeFileIds);
        latest.current.editing.set(message.id);
      });
    },
    onDelete: (message) => { void deleteWithConfirm(shared, message); },
    // No toast: the "New" line and the bold channel are the confirmation (a toast covered the composer, QA 1585).
    onMarkUnread: (message) => {
      store.markUnread(channelId, message).then(() => { latest.current.onMarkedUnread?.(); }, (reason) => notify.error(failureText(reason, "Could not mark unread")));
    },
    onCopyLink: (message) => copy(absoluteHref(message.href, window.location.origin), "Link copied"),
    onCopyText: (message) => copy(plainMentions(message.markdown, message.mentions) || message.text, "Text copied"),
    onReact: (message, emoji) => react(store, message, emoji),
    onActionSheet: (message, viaLongPress) => { if (channel) shared.openActionSheet({ message, inThread: options.inThread, canPost, canManage, channel, viaLongPress }); },
    onRetry: (clientId) => store.retry(clientId),
    onDiscard: (clientId) => store.discard(clientId),
    onPicking: (id) => latest.current.setPicking(id),
    onFollow: (message, on) => { store.follow(message.id, on).catch((reason) => notify.error(failureText(reason, on ? "Could not follow the thread" : "Could not unfollow the thread"))); },
    store,
    canAddPeople,
    canMentionChannel,
    where: dm ? "conversation" : "channel",
    onAddFromNotice: async (message, people) => {
      const ids = people.map((person) => person.id);
      await addMembers(channelId, ids);
      store.noticeAdded(message.id, ids);
    },
    // MSG-C: pins (D1555), forward (D1554), Mark unread for members while archived, the Pins panel from a system line, a file's confirm.
    canPin,
    onPin: async (message, on) => { await store.pin(message, on); },
    onForward: anyForwardTarget(shared.store.state.channels) ? (message) => shared.openForward(message, options.inThread) : undefined,
    canMarkUnread: member,
    onOpenPins: () => shared.go([segment, "pins"]),
    onConfirmSend: (clientId) => store.retry(clientId, true),
    onOpenHref: (href) => shared.openHref(href),
    // MSG-D (D1570): a card's buttons follow the same access, and may ask first.
    cardBlocked,
    confirm: shared.confirm,
    channelRule: rule ?? undefined,
    askChannel: askChannelMention(shared, name)
  }), [channel === null, canPost, canManage, canAddPeople, canMentionChannel, canPin, member, dm, segment, channelId, options.inThread, shared, cardBlocked, ruleKey, name]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Where `@channel` reaches, as the question names it: `#name`, or a group DM's title. */
const channelWhere = (view: ChannelView, me: string) => isDmKind(view.kind) ? conversationTitle(view, me) : `#${view.name}`;

/**
 * MSG-F (D1597): the question before an `@channel` reaches a large conversation (the app's confirm: a
 * history layer, so Back at 390 is Cancel; Enter confirms; focus goes back to the box).
 */
const askChannelMention = (shared: Pick<Shared, "confirm">, where: string) => (reach: number | null, opener: HTMLElement | null) =>
  shared.confirm({ ...channelMentionQuestion(where, reach), confirmLabel: "Send", opener });

function findMessage(store: MessagesStore, id: string): MessageView | null {
  for (const cache of Object.values(store.state.caches)) { const hit = cache.messages.find((item) => item.id === id); if (hit) return hit; }
  for (const thread of Object.values(store.state.threads)) {
    if (thread.root?.id === id) return thread.root;
    const hit = thread.replies.find((item) => item.id === id);
    if (hit) return hit;
  }
  return null;
}

/** Toggles your reaction (optimistic); the promise rejects with why it failed, for the row to say inline. */
function react(store: MessagesStore, message: MessageView, emoji: string): Promise<void> {
  const current = findMessage(store, message.id) ?? message;
  const { next, on } = toggleAggregate<string>(current.reactions, emoji);
  return store.react(current, emoji, on, next);
}

/** A reaction from the phone's sheets goes through the row on screen: its cap check, and an error said under the message. */
function reactInRow(message: MessageView, key: string, inThread: boolean) {
  window.dispatchEvent(new CustomEvent(ROW_REACT_EVENT, { detail: { id: message.id, key, inThread } }));
}

/** The phone's full emoji picker for a reaction (from the action sheet's "More emoji"), as a bottom sheet. */
function PhoneReactionSheet({ onClose, onPick, onFail, onWaiting, layerKey, reopen }: { onClose: () => void; onPick: (key: string) => void; onFail: (text: string) => void; onWaiting: (waiting: boolean) => void; layerKey: string; reopen: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  return <span ref={anchor} className="msg-phone-picker-anchor"><Suspense fallback={emojiLoading(true)}><FullReactionPicker sheet anchorRef={anchor} containerRef={anchor} onPick={onPick} onFail={onFail} onWaiting={onWaiting} onClose={onClose}
    history={{ layerKey, reopen }} /></Suspense></span>;
}

function copy(text: string, done: string) {
  navigator.clipboard.writeText(text).then(() => notify.success(done), () => notify.error("Could not copy"));
}

async function deleteWithConfirm(shared: Shared, message: MessageView) {
  const own = message.author?.id === shared.me;
  const ok = await shared.confirm({
    title: "Delete this message?",
    message: message.replyCount > 0 ? "The message is removed for everyone. Its thread stays, under a “deleted” note." : own ? "It is removed for everyone. This cannot be undone." : `${message.author?.name ?? "Their"} message is removed for everyone. This cannot be undone.`,
    confirmLabel: "Delete", danger: true
  });
  if (!ok) return;
  shared.store.remove(message).catch((reason) => notify.error(failureText(reason, "Could not delete the message")));
}

function sheetActions(shared: Shared, sheet: SheetState) {
  const { message, channel } = sheet;
  return {
    onReact: (emoji: string) => reactInRow(message, emoji, sheet.inThread),
    onReply: () => shared.go([channelSegment(channel), "t", message.threadRootId ?? message.id]),
    onEdit: () => window.dispatchEvent(new CustomEvent("msg:edit", { detail: { id: message.id, inThread: sheet.inThread } })),
    onCopyLink: () => copy(absoluteHref(message.href, window.location.origin), "Link copied"),
    onCopyText: () => copy(plainMentions(message.markdown, message.mentions) || message.text, "Text copied"),
    onFollow: (on: boolean) => { shared.store.follow(message.id, on).catch((reason) => notify.error(failureText(reason, "Could not change the thread follow"))); },
    onMarkUnread: () => { shared.store.markUnread(channel.id, message).then(() => window.dispatchEvent(new CustomEvent("msg:marked-unread")), (reason) => notify.error(failureText(reason, "Could not mark unread"))); },
    onDelete: () => { void deleteWithConfirm(shared, message); },
    // Through the row on screen: a refusal (100 pins) is said under the message.
    onPin: channel.you.canPin && message.kind === "user" && !message.deleted ? (on: boolean) => window.dispatchEvent(new CustomEvent(ROW_NOTE_EVENT, { detail: { id: message.id, inThread: sheet.inThread, pin: on } })) : undefined,
    onForward: message.kind === "user" && !message.deleted && (!message.agent || message.agent.state === "done") && anyForwardTarget(shared.store.state.channels) ? () => shared.openForward(message, sheet.inThread) : undefined,
    canMarkUnread: channel.you.role !== null || isDmKind(channel.kind)
  };
}

/** The phone sheet's Edit reaches the pane that shows the message (it owns the editing state). */
function useEditRequests(inThread: boolean, onEdit: (id: string) => void) {
  const ref = useRef(onEdit);
  ref.current = onEdit;
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; inThread: boolean }>).detail;
      if (detail.inThread === inThread) ref.current(detail.id);
    };
    window.addEventListener("msg:edit", listener);
    return () => window.removeEventListener("msg:edit", listener);
  }, []);
}

// ---------------------------------------------------------------- the channel

type ChannelRoute = Extract<MessagesRoute, { view: "channel" }>;

/**
 * Posting ended while the pane was open (archived, the role changed; review C): an open inline edit
 * closes (its save would only be refused, again and again), and files waiting in the composer go with
 * a quiet note (the composer itself is gone).
 */
/**
 * MSG-G (D1607): at phone width an open edit is a history layer: Back closes it (its words stay as the
 * message's draft, see editDraftModel) and keeps the conversation; Forward never reopens it.
 */
function useEditBackTarget(phone: boolean, active: boolean, editingId: string | null, close: () => void) {
  useHistoryDialogGuard(editIsBackTarget({ phone, active, editingId }), close, { reopen: null });
}

function usePostingEnded(canPost: boolean, pendingFiles: { current: number }, closeEditors: () => void) {
  const could = useRef(canPost);
  useEffect(() => {
    if (could.current && !canPost) {
      closeEditors();
      if (pendingFiles.current > 0) notify.warning(pendingFiles.current === 1 ? "Your file was not sent: you can't post here any more." : `Your ${pendingFiles.current} files were not sent: you can't post here any more.`);
      pendingFiles.current = 0;
    }
    could.current = canPost;
  }, [canPost]); // eslint-disable-line react-hooks/exhaustive-deps
}

function ChannelPane({ shared, route, active }: { shared: Shared; route: ChannelRoute; active: boolean }) {
  const { store, phone } = shared;
  const activeRef = useRef(active);
  activeRef.current = active;
  const channelId = useMessagesState(store, (state) => channelIdForShortId(state, route.shortId));
  const cache = useMessagesState(store, (state) => channelId ? state.caches[channelId] ?? null : null);
  // MSG-I (D1617): a first page showing a card waits (a few ms) for the card code, so nothing moves when it lands.
  const cardsHeld = useCardsHeld(Boolean(cache?.loaded), cache?.messages ?? NO_ROWS);
  const summary = useMessagesState(store, (state) => state.channels.find((item) => item.id === channelId) ?? null);
  // The channel's id for this visit, kept after its cache is dropped (removed, a 404), so the pane notices the drop.
  const idRef = useRef<string | null>(null);
  if (channelId) idRef.current = channelId;
  const dropped = useMessagesState(store, (state) => idRef.current ? state.dropped[idRef.current] ?? 0 : 0);
  // B2: back in a channel where messages arrived since you left (it is unread): open at the "New" line,
  // drawn from the cached rows at once (the revalidation only confirms it), not where you had scrolled.
  const [openNewLine] = useState(() => {
    if (!channelId) return null;
    const cached = store.state.caches[channelId];
    const listed = store.state.channels.find((item) => item.id === channelId);
    if (!cached?.loaded || cached.hasMoreAfter || !listed?.unread || cached.newLineSeq !== null) return cached?.newLineSeq ?? null;
    return firstUnreadSeq(cached.messages, listed.lastReadSeq, store.state.me);
  });
  const [status, setStatus] = useState<"ok" | "missing" | "error">("ok");
  const [reload, setReload] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  // `"integrations"`: opened from the outgoing banner, at its Integrations section (MSG-D).
  const [details, setDetails] = useState<boolean | "integrations">(false);
  // A webhook's bell row (`…/integrations/<id>`, review MSG-D B4): the details at Integrations, that row highlighted.
  const [hookHighlight, setHookHighlight] = useState<string | null>(null);
  const channelFrame = useMessagesState(store, () => channelId ? store.channelFrame(channelId) : 0);
  const reopenDetails = useCallback(() => setDetails(true), []);
  useLayerOpener(LAYER.details, (id) => { if (id === channelId) setDetails(true); });
  // MSG-C (D1559): a conversion dialog (from the details sheet or a group DM's people sheet).
  const [converting, setConverting] = useState<ConvertKind | null>(null);
  useLayerOpener(LAYER.convert, (arg) => { const [id, kind] = arg.split("."); if (id === channelId && (kind === "group" || kind === "private" || kind === "public")) setConverting(kind); });
  // Files dropped anywhere on the conversation go to its composer (D1553); the thread pane takes its own.
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const [holdRead, setHoldRead] = useState(false);
  const [flashId, setFlashId] = useState<string | null>(null);
  const view = cache?.view ?? null;
  const composerRef = useRef<HTMLDivElement>(null);
  const refocus = useCallback(() => { composerRef.current?.querySelector("textarea")?.focus({ preventScroll: true }); }, []);

  // D1534: each time the pane is shown again is a new visit (revalidated, a fresh "New" line when
  // messages arrived meanwhile); hidden, it lets go of the visit's state.
  const [visit, setVisit] = useState(0);
  const [reopen, setReopen] = useState(0);
  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    if (!active) {
      setDetails(false);
      setConverting(null);
      setHoldRead(false);
      if (channelId) store.setNewLine(channelId, null);
      return;
    }
    // The visit's revalidation waits until the switch is painted (review C: a state change here
    // re-rendered the pane before the paint the 50 ms budget measures).
    let visitTimer: number | null = null;
    const visitFrame = requestAnimationFrame(() => { visitTimer = window.setTimeout(() => { if (activeRef.current) setVisit((value) => value + 1); }, 0); });
    const cancelVisit = () => { cancelAnimationFrame(visitFrame); if (visitTimer !== null) window.clearTimeout(visitTimer); };
    const cached = channelId ? store.state.caches[channelId] : null;
    const listed = store.state.channels.find((item) => item.id === channelId);
    if (channelId && cached?.loaded && !cached.hasMoreAfter && listed?.unread) {
      const line = firstUnreadSeq(cached.messages, listed.lastReadSeq, store.state.me);
      if (line !== null) { store.setNewLine(channelId, line); setReopen((value) => value + 1); }
    }
    if (cached?.loaded) endSwitch();
    // The composer takes focus once the channel is painted: focusing restyles the page, which is not
    // to happen inside the switch (D1518's 50 ms).
    if (phone || route.threadId) return cancelVisit;
    let timer: number | null = null;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => { if (activeRef.current) refocus(); }, 0); });
    return () => { cancelVisit(); cancelAnimationFrame(frame); if (timer !== null) window.clearTimeout(timer); };
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  // Each visit: the channel (with your access now), then its messages: the first page, or a revalidation of the cache.
  useEffect(() => {
    if (!active) return undefined;
    let live = true;
    const first = visit === 0;
    setStatus("ok");
    store.loadChannel(route.shortId).then(async (channel) => {
      if (!live) return;
      const current = store.state.caches[channel.id];
      if (!current?.loaded) await store.loadInitial(channel);
      else {
        if (first && openNewLine !== null && current.newLineSeq === null) store.setNewLine(channel.id, openNewLine);
        await store.revalidate(channel.id);
        const fresh = store.state.caches[channel.id];
        if (!fresh) return;
        const unread = store.state.channels.find((item) => item.id === channel.id)?.unread;
        if (unread && fresh.newLineSeq === null) store.setNewLine(channel.id, firstUnreadSeq(fresh.messages, channel.you.lastReadSeq, store.state.me));
      }
    }).catch((reason) => {
      if (!live) return;
      const code = errorStatus(reason);
      setStatus(code === 404 || code === 403 ? "missing" : "error");
    });
    return () => { live = false; };
  }, [route.shortId, reload, dropped, store, visit]); // eslint-disable-line react-hooks/exhaustive-deps

  // The phone sheet's Mark unread holds the read mark too (the toolbar's does it through onMarkedUnread).
  useEffect(() => {
    const listener = () => { if (activeRef.current) setHoldRead(true); };
    window.addEventListener("msg:marked-unread", listener);
    return () => window.removeEventListener("msg:marked-unread", listener);
  }, []);

  // Leaving: the "New" line goes (it stays only for the visit), and a channel left at its bottom is trimmed.
  useEffect(() => () => {
    if (!channelId) return;
    store.setNewLine(channelId, null);
    store.trim(channelId);
  }, [channelId, store]);

  // The canonical segment (a renamed channel's old link, a bare short id) replaces the address.
  useEffect(() => {
    if (!view || !active) return;
    const segment = channelSegment(view);
    if (segment !== route.segment) shared.go([segment, ...(route.threadId ? ["t", route.threadId] : route.messageId ? ["m", route.messageId] : route.panel === "pins" ? ["pins"] : [])], { replace: true });
  }, [view?.name, view?.shortId, active]); // eslint-disable-line react-hooks/exhaustive-deps

  // `…/integrations[/<webhookId>]` is an entry point (a bell row): the address becomes the channel's (the
  // entry stays in history), then the details sheet opens at Integrations as its own layer, so Back closes
  // it and lands on the channel. Someone who cannot read the channel gets the pane's "not available".
  useEffect(() => {
    if (route.panel !== "integrations" || !view || !active) return;
    const webhookId = route.webhookId ?? null;
    const section = isDmKind(view.kind) ? true : "integrations" as const;
    shared.go([channelSegment(view)], { replace: true });
    // Not cleared when the route changes: that change is the replace just above.
    window.setTimeout(() => whenHistorySettled(() => { if (!activeRef.current) return; setHookHighlight(webhookId); setDetails(section); }), 0);
  }, [route.panel, route.webhookId, view !== null, active]); // eslint-disable-line react-hooks/exhaustive-deps

  // A permalink: the page around the message, then a short highlight.
  useEffect(() => {
    if (!channelId || !route.messageId || !cache?.loaded || !activeRef.current) return undefined;
    let live = true;
    let timer: number | null = null;
    store.loadAround(channelId, route.messageId).then((message) => {
      if (!live) return;
      if (!message) { notify.warning("That message is no longer available."); return; }
      setFlashId(message.id);
      timer = window.setTimeout(() => setFlashId(null), FLASH_MS);
    }, () => undefined);
    return () => { live = false; if (timer !== null) window.clearTimeout(timer); };
  }, [channelId, route.messageId, cache?.loaded, store]);

  // Previewing a public channel (not a member): no stream events (D1523), so poll while visible: the
  // channel itself first (made private or binned: a 404 drops the cache and the pane says it is not
  // available; archived or renamed: the view follows), then its new messages. Coming back to the tab
  // checks at once (review C B2).
  const previewing = view !== null && view.you.level === "read";
  useEffect(() => {
    if (!previewing || !channelId || !active) return undefined;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      void store.loadChannel(route.shortId).then(() => store.revalidate(channelId)).catch(() => undefined);
    };
    const timer = window.setInterval(check, NON_MEMBER_POLL_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", check); window.removeEventListener("focus", check); };
  }, [previewing, channelId, store, active, route.shortId]);

  // Not available, then yours again (a channel restored from the Bin, re-added): the pane loads by itself.
  const listedAgain = useMessagesState(store, (state) => state.channels.some((item) => item.shortId === route.shortId));
  useEffect(() => { if (status === "missing" && listedAgain && active) setReload((value) => value + 1); }, [listedAgain]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => { if (activeRef.current && cache?.loaded && view) endSwitch(); }, [cache?.loaded, view !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  // The header's pin count (D1555): loaded once the channel is painted (not inside the switch), then kept live.
  // Until the pins load, the count the channel came with (drawn at once: no shift in the header, review C).
  const loadedPins = useMessagesState(store, (state) => channelId ? state.pins?.[channelId]?.length ?? null : null);
  const pinCount = loadedPins ?? view?.pinCount ?? null;
  const pinsLoaded = loadedPins !== null;
  useEffect(() => {
    if (!active || !channelId || !cache?.loaded || pinsLoaded) return undefined;
    const timer = window.setTimeout(() => { void store.loadPins(channelId).catch(() => undefined); }, 400);
    return () => window.clearTimeout(timer);
  }, [active, channelId, cache?.loaded, pinsLoaded, store]);

  const archived = Boolean(view?.archivedAt);
  const pendingFiles = useRef(0);
  usePostingEnded(Boolean(view?.you.canPost) && !archived, pendingFiles, () => setEditingId(null));
  useEditBackTarget(phone, active, editingId, () => setEditingId(null));
  // Review C B8: every drag of files over the open pane is caught (the browser never opens the file in
  // place of the app); where files cannot go, the overlay says why and the drop does nothing.
  const dropNo = dropRefusal({ archived, canPost: Boolean(view?.you.canPost), canJoin: Boolean(view?.you.canJoin), canAttach: Boolean(view?.you.canAttach), loaded: Boolean(view), role: shared.role });
  const drop = useFileDrop((files) => { if (!dropNo) attachRef.current?.(files); }, { enabled: active });

  useEditRequests(false, (id) => { if (activeRef.current && cache?.messages.some((item) => item.id === id)) setEditingId(id); });

  const actions = useRowActionsValue(shared, view, { inThread: false, editing: { id: editingId, set: setEditingId }, setPicking: setPickingId, onMarkedUnread: () => setHoldRead(true), onRefocus: refocus });

  const paneProps = { "data-active": active ? "true" : "false", inert: !active || undefined, "aria-hidden": active ? undefined : true } as const;
  if (status === "missing") {
    return <section className="msg-channel-pane msg-state-pane" {...paneProps}><div className="msg-state">
      <EmptyState icon={Hash} title="This conversation isn't available any more." action={{ label: "All channels", onClick: () => shared.go([]) }}>It may come back if someone restores it or adds you to it.</EmptyState>
    </div></section>;
  }
  // A load that failed keeps the channel's header (its name from your list when known), with Retry below it.
  const failed = status === "error" && !cache?.loaded;
  const you = view?.you;
  const read = view && you?.lastReadSeq !== null && you?.level !== "read" ? { lastReadSeq: you!.lastReadSeq, unread: Boolean(summary?.unread), hold: holdRead, onRead: (seq: number) => { void store.markRead(view.id, seq).catch(() => undefined); } } : null;
  const empty = Boolean(cache?.loaded && !cache.messages.length && !cache.pending.length && !cache.hasMoreBefore);
  const conversation = view ?? summary;
  const dm = conversation ? isDmKind(conversation.kind) : false;
  const Icon = conversation?.kind === "private" ? Lock : Hash;
  const title = conversation ? conversationTitle(conversation, shared.me) : null;
  /** "#general", or a DM's people. */
  const named = title === null ? null : dm ? title : `#${title}`;
  const pinsOpen = route.panel === "pins";
  const segmentNow = view ? channelSegment(view) : route.segment;
  // MSG-C: the pins button (with its count) and, for members, the bell (level, mute, star).
  const headerTools = view ? <div className="msg-header-tools">
    <button type="button" className={`msg-icon-button msg-pins-button${pinCount ? " has-count" : ""}${pinsOpen ? " active" : ""}`} aria-pressed={pinsOpen}
      aria-label={pinCount ? `${pinCount} pinned ${pinCount === 1 ? "message" : "messages"}` : "Pinned messages"} title="Pinned messages"
      onClick={() => pinsOpen ? backTo(shared, [segmentNow]) : shared.go([segmentNow, "pins"])}>
      <Pin aria-hidden="true" />{pinCount ? <span className="msg-pins-count">{pinCount}</span> : null}
    </button>
    {view.you.notify && <BellMenu state={settingsOf(view.kind, view.you)} onChange={(patch) => store.setMembership(view.id, patch)} />}
  </div> : null;

  return <section className={`msg-channel-pane${route.threadId || pinsOpen ? " msg-has-thread" : ""}${dm ? " msg-dm-pane" : ""}${drop.dragging ? " msg-dropping" : ""}`} aria-label={named ?? "Channel"} {...paneProps} {...drop.bind}>
    <header className="msg-channel-header">
      {phone && <button type="button" className="msg-icon-button msg-back" aria-label="All conversations" onClick={() => backTo(shared, [])}><ChevronLeft /></button>}
      {/* D1535 step 2: the channel column gave way to the thread; this brings it back by closing the thread (CSS shows it then only). */}
      {route.threadId && view && <button type="button" className="msg-show-channels" title="Show the channel list (closes the thread)" onClick={() => closeThread(shared, view, route.threadId!)}>
        <PanelLeftOpen aria-hidden="true" /><span>Channels</span>
      </button>}
      {failed ? <div className="msg-channel-title">{title ? <h1>{dm ? null : <Icon aria-hidden="true" />}<span>{title}</span></h1> : <h1><span>Channel</span></h1>}</div>
        : view && dm ? <>
          {/* A DM (D1537): its people, no topic; the people button lists them (no roles, no add, no leave). */}
          <button type="button" className="msg-dm-title" onClick={() => setDetails(true)} title={`${title}: people in this conversation`}>
            <DmAvatar people={view.people} me={shared.me} size="header" />
            <h1 className={dmBot(view, shared.me) ? "msg-dm-bot-title" : undefined}><span>{title}</span>{dmBot(view, shared.me) && <span className="msg-bot-badge">BOT</span>}{view.you.muted && <BellOff className="msg-title-muted" aria-label="Muted" />}</h1>
          </button>
          {headerTools}
          {view.kind === "group_dm" && <button type="button" className="msg-members-button" onClick={() => setDetails(true)} aria-label={`${view.memberCount} people. Conversation details`} title="People in this conversation">
            <Users aria-hidden="true" /><span>{view.memberCount}</span>
          </button>}
        </>
        : view ? <>
        <div className="msg-channel-title">
          {/* The name opens the channel's details (review MSG-D B8, as in Slack); the members button stays. */}
          <h1><button type="button" className="msg-title-button" onClick={() => setDetails(true)} title="Channel details">{archived ? <Archive aria-hidden="true" /> : <Icon aria-hidden="true" />}<span>{view.name}</span></button>{view.you.muted && <BellOff className="msg-title-muted" aria-label="Muted" />}</h1>
          {view.topic && <p className="msg-topic" title={view.topic}>{view.topic}</p>}
        </div>
        {headerTools}
        <button type="button" className="msg-members-button" onClick={() => setDetails(true)} aria-label={`${view.memberCount} ${view.memberCount === 1 ? "member" : "members"}. Channel details`} title="Channel details">
          <Users aria-hidden="true" /><span>{view.memberCount}</span>
        </button>
      </> : <div className="msg-channel-title"><span className="msg-title-skeleton" /></div>}
    </header>
    {drop.dragging && <div className={`msg-drop-overlay${dropNo ? " msg-drop-refused" : ""}`} aria-hidden="true"><div>{dropNo ? <Ban /> : <Upload />}<strong>{dropNo ?? `Drop to share in ${named ?? "the conversation"}`}</strong>
      {!dropNo && <span>Up to 10 files in one message</span>}</div></div>}
    <div className="msg-timeline-wrap">
      {/* D1575, D1598: a channel whose messages an outgoing webhook sends out says so to everyone who reads it (it comes with the channel: no shift). */}
      {view && showsOutgoingBanner(view) && <p className="msg-outgoing-banner" role="note"><Send aria-hidden="true" /><span>{outgoingBannerText(view.outgoing.hosts)}{view.outgoing.hosts.length > 2 && <> <button type="button" className="msg-broadcast-link" onClick={() => setDetails("integrations")}>See which</button></>}</span></p>}
      <StreamBar state={shared.streamState} />
      {failed ? <div className="msg-state">
        <EmptyState icon={CircleAlert} title="This channel could not load" action={{ label: "Retry", onClick: () => setReload((value) => value + 1) }}>Check your connection, then try again.</EmptyState>
      </div> : actions && view && cache ? <RowActionsContext.Provider value={actions}>
        <Timeline key={view.id} active={active} reopen={reopen} scrollKey={view.id} me={shared.me} label={`Messages in ${named}`} messages={cache.messages} pending={cache.pending}
          loaded={cache.loaded && !cardsHeld} hasMoreBefore={cache.hasMoreBefore} hasMoreAfter={cache.hasMoreAfter} newLineSeq={cache.newLineSeq ?? openNewLine}
          head={dm ? <DmIntro channel={view} me={shared.me} /> : <ChannelIntro channel={view} empty={empty} />} editingId={editingId} pickingId={pickingId} flashId={flashId} permalinkId={route.messageId}
          onLoadOlder={() => { void store.loadOlder(view.id).catch(() => undefined); }} onLoadNewer={() => { void store.loadNewer(view.id).catch(() => undefined); }}
          onJumpLatest={() => { void store.loadLatest(view.id).catch(() => undefined); }} read={read} />
      </RowActionsContext.Provider> : <Timeline key="loading" scrollKey="loading" me={shared.me} label="Messages" messages={[]} pending={[]} loaded={false} hasMoreBefore={false} hasMoreAfter={false}
        newLineSeq={null} editingId={null} pickingId={null} flashId={null} permalinkId={null} />}
    </div>
    <div ref={composerRef} className="msg-composer-slot">
      {view && !failed && (archived ? <ArchivedBar channel={view} onUnarchive={() => store.archive(view.id, false).then(() => undefined)} />
        : view.you.canPost ? <Composer scope={{ userId: shared.me, channelId: view.id }} label={composerPlaceholder(view, shared.me)} placeholder={composerPlaceholder(view, shared.me)} autoFocus={!route.threadId && !pinsOpen}
        canMentionChannel={channelMentionRule(view).allowed} canMentionAgents={Boolean(view.you.canMentionAgents)} agentsHint={agentsHint(view.you.agentsReason)} channelRule={channelMentionRule(view)} askChannel={askChannelMention(shared, channelWhere(view, shared.me))} activity={() => authorActivity(store.state.caches[view.id]?.messages ?? [])}
        canAttach={Boolean(view.you.canAttach)} attachRef={attachRef} role={shared.role} pendingFilesRef={pendingFiles}
        onSend={(text, options) => { store.send(view.id, text, { files: options.files, confirmFiles: options.confirmFiles }); }}
        onEditLast={() => {
          const last = cache ? lastOwnEditable(cache.messages, shared.me) : null;
          if (!last) return false;
          setEditingId(last.id);
          return true;
        }}
        onEscape={route.threadId ? () => closeThread(shared, view, route.threadId!) : undefined}
        onNavigate={shared.navigateChannels} />
        : view.you.canJoin ? <JoinBar channel={view} onJoin={() => store.join(view.id).then(() => undefined)} />
          : <p className="msg-read-only" role="note">You can read this channel but not post in it.</p>)}
    </div>
    {route.threadId && view && <ThreadPane shared={shared} channel={view} rootId={route.threadId} active={active} />}
    {pinsOpen && !route.threadId && view && <Suspense fallback={null}><PinsHost store={store} channel={view} me={shared.me} context={shared.context} active={active} confirm={shared.confirm}
      onClose={() => backTo(shared, [segmentNow])} onJump={(messageId) => shared.go([segmentNow, "m", messageId])} /></Suspense>}
    {converting && view && <HistoryDialogReopen.Provider value={() => setConverting(converting)}><Suspense fallback={null}>
      <ConvertDialog channel={view} kind={converting} onClose={() => setConverting(null)} onConvert={(body) => store.convert(view.id, body)}
        onDone={(result) => {
          // Converted: the details sheet under it goes too; a group DM's address becomes the channel's.
          setDetails(false);
          if (channelSegment(result.channel) !== route.segment) window.setTimeout(() => whenHistorySettled(() => shared.go([channelSegment(result.channel)], { replace: true })), 0);
        }} />
    </Suspense></HistoryDialogReopen.Provider>}
    {details && view && dm && <HistoryDialogReopen.Provider value={reopenDetails}><Suspense fallback={null}><DmPeopleSheet layerKey={`${LAYER.details}:${view.id}`} channel={view} me={shared.me} title={title ?? "Direct message"} onClose={() => setDetails(false)}
      hidden={Boolean(converting)} onConvert={() => setConverting("group")}
      onHide={async () => {
        await shared.store.hide(view.id);
        setDetails(false);
        // The sheet's history layer goes first, then the address moves to the list.
        window.setTimeout(() => { whenHistorySettled(() => shared.go([], { replace: true })); }, 0);
      }} /></Suspense></HistoryDialogReopen.Provider>}
    {details && view && !dm && <HistoryDialogReopen.Provider value={reopenDetails}><Suspense fallback={null}><DetailsSheet layerKey={`${LAYER.details}:${view.id}`} at={details === "integrations" ? "integrations" : undefined} webhookId={hookHighlight} frame={channelFrame} channel={view} me={shared.me} onClose={() => { setDetails(false); setHookHighlight(null); }} askConfirm={shared.confirm}
      admin={shared.role === "admin"} onOpenSettings={() => { setDetails(false); window.setTimeout(() => whenHistorySettled(() => shared.openHref("/settings/workspace")), 0); }}
      onRename={async (patch) => { await store.rename(view.id, patch); }}
      onJoin={async () => { await store.join(view.id); }}
      onArchive={async (on) => { await store.archive(view.id, on); }}
      hidden={Boolean(converting)} onConvert={(kind) => setConverting(kind)}
      onDelete={() => { void deleteChannel(shared, view, () => setDetails(false)); }}
      onClaimed={() => store.loadChannel(view.id)}
      onLeave={async () => {
        await store.leave(view.id);
        setDetails(false);
        notify.success(`You left #${view.name}`);
        if (view.kind === "private") shared.go([], { replace: true });
        else setReload((value) => value + 1);
      }} /></Suspense></HistoryDialogReopen.Provider>}
  </section>;
}

/** A view's place while its code loads (the same pane, empty: no flash of another layout). */
function ViewFallback() {
  return <section className="msg-channel-pane msg-view-pane" aria-busy="true" data-active="true" />;
}

/** The start of a DM's history (Slack's wording), with its people's pictures; notes to self say so. */
function DmIntro({ channel, me }: { channel: ChannelView; me: string }) {
  const intro = dmIntroText(channel, me);
  return <div className="msg-intro msg-dm-intro">
    <DmAvatar people={channel.people} me={me} size="intro" />
    <h3 className="msg-intro-title" title={intro.title}>{intro.title}</h3>
    <p className="msg-intro-text">{intro.text}{isSelfDm(channel, me) ? "" : channel.kind === "group_dm" ? " Everyone here gets a notification for each message." : ""}</p>
  </div>;
}

/** An archived channel's composer slot (D1556): what it is, and Unarchive for managers and owners. */
function ArchivedBar({ channel, onUnarchive }: { channel: ChannelView; onUnarchive: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <div className="msg-join-bar msg-archived-bar" role="note">
    <p><Archive aria-hidden="true" className="msg-inline-icon" /><span><strong>This channel is archived.</strong> You can read and search it, but nobody can post or change it.{error && <span className="msg-inline-error" role="alert"> {error}</span>}</span></p>
    {channel.you.canArchive && <button type="button" className="action-button secondary" disabled={busy} onClick={() => {
      setBusy(true);
      setError(null);
      void onUnarchive().catch((reason) => setError(failureText(reason, "Could not unarchive."))).finally(() => setBusy(false));
    }}><ArchiveRestore aria-hidden="true" />{busy ? "Unarchiving…" : "Unarchive"}</button>}
  </div>;
}

/** "Delete channel…" (owners, D1556), confirmed in the details sheet: to the Bin, then back to the list. */
async function deleteChannel(shared: Shared, channel: ChannelView, closeDetails: () => void) {
  try {
    await shared.store.binChannel(channel.id);
    closeDetails();
    notify.success(`#${channel.name} is in the Bin`);
    window.setTimeout(() => whenHistorySettled(() => shared.go([], { replace: true })), 0);
  } catch (reason) { notify.error(failureText(reason, "Could not delete the channel")); }
}

function JoinBar({ channel, onJoin }: { channel: ChannelView; onJoin: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <div className="msg-join-bar">
    <p>You are viewing <strong>#{channel.name}</strong>. Join to post and react.{error && <span className="msg-inline-error" role="alert"> {error}</span>}</p>
    <button type="button" className="action-button" disabled={busy} onClick={() => {
      setBusy(true);
      setError(null);
      void onJoin().catch((reason) => setError(failureText(reason, "Could not join."))).finally(() => setBusy(false));
    }}><LogIn aria-hidden="true" />{busy ? "Joining…" : "Join channel"}</button>
  </div>;
}

function StreamBar({ state }: { state: StreamState }) {
  const [shown, setShown] = useState(false);
  const off = state === "reconnecting" || state === "polling";
  // Only a drop that lasts: a blip never flashes the bar.
  useEffect(() => {
    if (!off) { setShown(false); return undefined; }
    const timer = window.setTimeout(() => setShown(true), 1500);
    return () => window.clearTimeout(timer);
  }, [off]);
  if (!shown) return null;
  return <div className="msg-stream-bar" role="status"><WifiOff aria-hidden="true" />{state === "polling" ? "Live updates paused: refreshing every 15 seconds." : "Reconnecting…"}</div>;
}

/**
 * Where each Messages address was opened from (this tab), so a Back or Close button whose target is the
 * entry before goes back in history instead of stacking a new entry (Back and Forward stay a clean
 * list → channel → thread).
 */
const cameFrom = new Map<string, string>();
/** Tests: forget this module's tab-level state (where each address was opened from). */
export function resetMessagesAppForTests() { cameFrom.clear(); forgetEditDrafts(); forgetStandIns(); }
/** Tests: how many addresses remember where they were opened from. */
export const cameFromSizeForTests = () => cameFrom.size;

function backTo(shared: Shared, path: string[]) {
  const target = formatMessagesPath(path);
  if (cameFrom.get(window.location.pathname) === target && window.history.length > 1) window.history.back();
  else shared.go(path);
}

function closeThread(shared: Shared, channel: ChannelView, rootId: string) {
  backTo(shared, [channelSegment(channel)]);
  // Focus goes back to the message whose thread was open.
  window.setTimeout(() => {
    const row = document.querySelector<HTMLElement>(`.msg-channel-pane .msg-rows > [data-message-id="${CSS.escape(rootId)}"]`);
    if (row) row.focus({ preventScroll: true });
    else document.querySelector<HTMLTextAreaElement>('.msg-channel-pane[data-active="true"] > .msg-composer-slot .msg-composer-input')?.focus({ preventScroll: true });
  }, 60);
}

// ---------------------------------------------------------------- the thread

/** MSG-I (D1617): what a malformed thread id shows: not available, nothing to load. */
const MALFORMED_THREAD: ThreadCache = { ...emptyThread(""), loaded: true, gone: true };
const NO_ROWS: MessageView[] = [];

function ThreadPane({ shared, channel, rootId, active }: { shared: Shared; channel: ChannelView; rootId: string; active: boolean }) {
  const { store } = shared;
  const loadedThread = useMessagesState(store, (state) => state.threads[rootId] ?? null);
  // MSG-I (D1617): a malformed id in the address is "not available" at once, with no request.
  const malformed = malformedThreadId(rootId);
  const thread = malformed ? MALFORMED_THREAD : loadedThread;
  // MSG-F (D1596): a thread of another conversation, opened under this one: its own conversation's
  // address replaces this one (no new history entry), and nothing of it shows here meanwhile. When that
  // conversation cannot be opened, the thread is "not available", as a made-up id is (T810).
  const place = threadPlace(channel.id, thread);
  const threadRows = useMemo(() => thread?.root ? [thread.root, ...thread.replies] : NO_ROWS, [thread?.root, thread?.replies]);
  const cardsHeld = useCardsHeld(Boolean(thread?.loaded && thread.root), threadRows);
  const away = place.kind === "elsewhere";
  const elsewhere = away ? place.channelId : null;
  useEffect(() => {
    if (!elsewhere || !active) return undefined;
    let live = true;
    store.loadChannel(elsewhere).then(
      (view) => { if (live) window.setTimeout(() => whenHistorySettled(() => { if (live) shared.go(threadPathIn(view, rootId), { replace: true }); }), 0); },
      // Not only while this effect lives: the refusal itself drops the conversation (and this thread) first.
      () => store.threadGone(rootId));
    return () => { live = false; };
  }, [elsewhere, active, rootId, store]); // eslint-disable-line react-hooks/exhaustive-deps
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const paneRef = useRef<HTMLElement>(null);
  const refocus = useCallback(() => { paneRef.current?.querySelector<HTMLTextAreaElement>(".msg-composer-input")?.focus({ preventScroll: true }); }, []);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { if (!malformed) void store.loadThread(rootId, channel.id).catch(() => undefined); }, [rootId, channel.id, store, attempt, malformed]);
  useEditRequests(true, (id) => { if (active && (thread?.replies.some((item) => item.id === id) || thread?.root?.id === id)) setEditingId(id); });
  const actions = useRowActionsValue(shared, channel, { inThread: true, editing: { id: editingId, set: setEditingId }, setPicking: setPickingId, onRefocus: refocus });
  const close = () => closeThread(shared, channel, rootId);
  const attachRef = useRef<((files: File[]) => void) | null>(null);
  const canCompose = channel.you.canPost && !channel.archivedAt;
  const pendingFiles = useRef(0);
  usePostingEnded(canCompose, pendingFiles, () => setEditingId(null));
  useEditBackTarget(shared.phone, active, editingId, () => setEditingId(null));
  const dropNo = dropRefusal({ archived: Boolean(channel.archivedAt), canPost: channel.you.canPost, canAttach: Boolean(channel.you.canAttach), gone: Boolean(thread?.gone), role: shared.role });
  const drop = useFileDrop((files) => { if (!dropNo) attachRef.current?.(files); }, { enabled: active });
  // The thread's own drop zone: a drop it caught never reaches the channel's (one it left alone does: B8).
  const stop = <T extends { stopPropagation: () => void; defaultPrevented: boolean }>(handler: (event: T) => void) => (event: T) => { handler(event); if (event.defaultPrevented) event.stopPropagation(); };
  // Escape anywhere in the thread (not in a picker or a dialog, which handle their own) closes it.
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector(".file-dialog")) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest(".msg-edit")) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => { if (!shared.phone && active) paneRef.current?.querySelector<HTMLTextAreaElement>(".msg-composer-input")?.focus({ preventScroll: true }); }, [rootId, shared.phone, thread?.loaded, active]);

  // D1540: a thread with unread replies is read once it has been on screen a second (as a channel's
  // bottom is), and only while the tab is visible; also a thread you do not follow whose replies
  // still count mentions for you (B3: the server keeps a non-follower's read position as well).
  const root = thread?.root ?? null;
  const mentionCount = useMessagesState(store, (state) => state.channels.find((item) => item.id === channel.id)?.mentionCount ?? 0);
  const lastSeq = thread?.replies.at(-1)?.seq ?? null;
  const due = threadReadDue({ following: root?.following ?? null, threadUnread: root?.threadUnread ?? null, mentionCount, lastSeq, marked: store.markedThreads.get(rootId) ?? null });
  useThreadRead(store, rootId, active && !away && Boolean(thread?.loaded) && due, lastSeq, threadActivityMark(away ? [] : thread?.replies ?? []));

  const dm = isDmKind(channel.kind);
  const where = dm ? conversationTitle(channel, shared.me) : `#${channel.name}`;
  const following = away ? null : root?.following ?? null;
  const [followError, setFollowError] = useState<string | null>(null);
  const toggleFollow = () => {
    if (!root || following === null) return;
    setFollowError(null);
    store.follow(root.id, !following).catch((reason) => setFollowError(failureText(reason, "Could not change it")));
  };

  return <aside ref={paneRef} className={`msg-thread-pane${drop.dragging ? " msg-dropping" : ""}`} aria-label="Thread"
    onDragEnter={stop(drop.bind.onDragEnter)} onDragOver={stop(drop.bind.onDragOver)} onDragLeave={stop(drop.bind.onDragLeave)} onDrop={stop(drop.bind.onDrop)}>
    {drop.dragging && <div className={`msg-drop-overlay msg-drop-thread${dropNo ? " msg-drop-refused" : ""}`} aria-hidden="true"><div>{dropNo ? <Ban /> : <Upload />}<strong>{dropNo ?? "Drop to reply with files"}</strong></div></div>}
    <header className="msg-thread-header">
      {/* D1535: Back where the thread replaces the timeline (phones, a module under 780 px); Close otherwise. CSS shows one of them. */}
      <button type="button" className="msg-icon-button msg-back msg-thread-back" aria-label={`Back to ${where}`} onClick={close}><ChevronLeft /></button>
      <div className="msg-thread-title"><h2>Thread</h2><span>{where}</span></div>
      {following !== null && !thread?.gone && <button type="button" className={`msg-follow-button${following ? " following" : ""}`} aria-pressed={following} onClick={toggleFollow}
        title={following ? "Following: you are notified about replies. Click to unfollow." : "Follow this thread to be notified about replies"}>
        {following ? <BellRing aria-hidden="true" /> : <Bell aria-hidden="true" />}<span>{following ? "Following" : "Follow"}</span>
      </button>}
      <button type="button" className="msg-icon-button msg-thread-close" aria-label="Close thread" title="Close thread (Escape)" onClick={close}><X /></button>
    </header>
    {followError && <p className="msg-inline-error msg-follow-error" role="alert">{followError}</p>}
    {actions && <RowActionsContext.Provider value={actions}>
      {thread?.gone ? <div className="msg-state"><EmptyState compact icon={Hash} title="This thread is not available">Its first message was deleted, or you can no longer read it.</EmptyState></div>
        : <Timeline key={rootId} scrollKey={`thread:${rootId}`} me={shared.me} label="Replies" messages={away ? [] : thread?.replies ?? []} pending={away ? [] : thread?.pending ?? []}
          loaded={Boolean(thread?.loaded && thread.root) && !away && !cardsHeld} hasMoreBefore={false} hasMoreAfter={false} newLineSeq={null} days={false} headFirst
          failed={thread?.failed ? <div className="msg-state msg-thread-state">
            <EmptyState compact icon={CircleAlert} title="This thread could not load" action={{ label: "Retry", onClick: () => setAttempt((value) => value + 1) }}>Check your connection, then try again.</EmptyState>
          </div> : undefined}
          active={active} head={thread?.root && !away ? <ThreadHead root={thread.root} editing={editingId === thread.root.id} picking={pickingId === thread.root.id} /> : null}
          editingId={editingId} pickingId={pickingId} flashId={null} permalinkId={null} />}
    </RowActionsContext.Provider>}
    {!thread?.gone && !away && canCompose && <Composer scope={{ userId: shared.me, channelId: channel.id, threadRootId: rootId }} label="Reply in thread" placeholder="Reply…" broadcastTo={dm ? (channel.kind === "group_dm" ? "the conversation" : conversationTitle(channel, shared.me)) : `#${channel.name}`}
      canAttach={Boolean(channel.you.canAttach)} attachRef={attachRef} role={shared.role} pendingFilesRef={pendingFiles}
      autoFocus={!shared.phone} onSend={(text, options) => { store.send(channel.id, text, { threadRootId: rootId, broadcast: options.broadcast, files: options.files, confirmFiles: options.confirmFiles }); }}
      canMentionChannel={channelMentionRule(channel).allowed} canMentionAgents={Boolean(channel.you.canMentionAgents)} agentsHint={agentsHint(channel.you.agentsReason)} channelRule={channelMentionRule(channel)} askChannel={askChannelMention(shared, channelWhere(channel, shared.me))} activity={() => authorActivity([...(store.state.caches[channel.id]?.messages ?? []), ...(thread?.replies ?? [])])}
      onEditLast={() => {
        const last = thread ? lastOwnEditable(thread.replies, shared.me) : null;
        if (!last) return false;
        setEditingId(last.id);
        return true;
      }}
      onEscape={close} />}
  </aside>;
}

/** How long a followed thread with unread replies must be on screen before it is marked read (as a channel's bottom). */
export const THREAD_READ_AFTER_MS = 1000;

/**
 * Marks a thread read after it has been shown THREAD_READ_AFTER_MS while the tab is visible; a hidden
 * tab waits until it is visible again (and the second starts then).
 */
function useThreadRead(store: MessagesStore, rootId: string, due: boolean, seq: number | null, activity: number | null = null) {
  useEffect(() => {
    if (!due || seq === null) return undefined;
    let timer: number | null = null;
    const start = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      if (document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => { timer = null; void store.markThreadRead(rootId, seq, activity).catch(() => undefined); }, THREAD_READ_AFTER_MS);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => { if (timer !== null) window.clearTimeout(timer); document.removeEventListener("visibilitychange", start); };
  }, [store, rootId, due, seq, activity]);
}

function ThreadHead({ root, editing, picking }: { root: MessageView; editing: boolean; picking: boolean }) {
  return <>
    <ol className="msg-rows msg-thread-root" aria-label="First message">
      <MessageRow message={root} compact={false} editing={editing} picking={picking} flash={false} focusable={false} rowKey={`root-${root.id}`} />
    </ol>
    <div className="msg-replies-divider"><span>{root.replyCount ? repliesLabel(root.replyCount) : "No replies yet"}</span></div>
  </>;
}
