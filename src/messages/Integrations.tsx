import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowLeft, Check, CircleAlert, Copy, Pause, Play, Plus, RefreshCw, Send, ShieldCheck, Trash2, Webhook, X, ScrollText, Pencil, AtSign } from "lucide-react";
import type { ChannelView } from "../../shared/messages";
import type { ChannelWebhooksResponse, DeliveryView, OutgoingEvent, WebhookDirection, WebhookView } from "../../shared/messageWebhooks";
import { api, ApiError } from "../api";
import { isGoogleReauthRequired, useAccountAuthLoader } from "../auth/accountAuth";
import { reauthBody, ReauthFields, reauthProblems, reauthReady } from "../auth/GoogleAccountCard";
import { useFieldErrors } from "../auth/fieldChecks";
import { ModalDialog } from "../files/Dialog";
import { FormError } from "../ui/FormError";
import { MoreMenu, type MoreMenuItem } from "../ui/MoreMenu";
import { useHistoryDialogGuard, useLayerReopen, newLayerReopenMemory, type LayerReopenMemory } from "../ui/useHistoryDialogGuard";
import { errorCode, errorStatus, retryAfterSeconds } from "./api";
import { fullTimeLabel } from "./timelineModel";
import { whenLabel } from "./viewsModel";
import {
  addWords, checkDestination, curlExample, DELIVERY_EVENT_LABELS, DELIVERY_POLL_MS, deliveryStatusLabel, EVENT_LABELS, incomingPrefixLabel, isReauthCode, managersSummary, membersSummary,
  outgoingStatement, switchOffText, webhookErrorText, webhookStateLabel, WORDS_MAX
} from "./webhookModel";
import "./integrations.css";

/**
 * Channel details → Integrations (docs/plan/MESSAGES.md §9.3–9.4, D1574, D1575; loaded with the details
 * sheet). Everyone in the channel sees what leaves it; managers and owners see both lists and add,
 * pause, rotate, edit and remove webhooks. Creating, rotating, removing and giving an outgoing webhook a
 * new address ask "Confirm it's you" with the app's shared fields (password and code, Google, a recovery
 * code) — unless this session confirmed with Google in the last 5 minutes, then it just happens. The
 * incoming URL and the signing secret are shown once: closing that screen (or Back) forgets them, and
 * Forward never brings them back. Each dialog is a history layer; the details sheet steps aside under it.
 */

// ---------------------------------------------------------------- the API (base /api/messages)

type Reauth = { password?: string; totpCode?: string; recoveryCode?: string };
const ref = (value: string) => encodeURIComponent(value);
const post = (body: unknown = {}): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
export const webhooksApi = {
  list: (channel: string) => api<ChannelWebhooksResponse>(`/messages/channels/${ref(channel)}/webhooks`),
  create: (channel: string, body: Record<string, unknown> & Reauth) => api<{ webhook: WebhookView; url?: string; secret?: string }>(`/messages/channels/${ref(channel)}/webhooks`, post(body)),
  update: (id: string, body: Record<string, unknown> & Reauth) => api<{ webhook: WebhookView }>(`/messages/webhooks/${ref(id)}`, { method: "PATCH", body: JSON.stringify(body) }),
  rotate: (id: string, body: Reauth) => api<{ webhook: WebhookView; url?: string; secret?: string }>(`/messages/webhooks/${ref(id)}/rotate`, post(body)),
  revoke: (id: string, body: Reauth) => api<{ revoked: true }>(`/messages/webhooks/${ref(id)}`, { method: "DELETE", body: JSON.stringify(body) }),
  test: (id: string) => api<{ delivery: DeliveryView }>(`/messages/webhooks/${ref(id)}/test`, post()),
  deliveries: (id: string, cursor: string | null) => api<{ deliveries: DeliveryView[]; nextCursor: string | null }>(`/messages/webhooks/${ref(id)}/deliveries${cursor ? `?cursor=${ref(cursor)}` : ""}`),
  resend: (deliveryId: string) => api<{ delivery: DeliveryView }>(`/messages/webhook-deliveries/${ref(deliveryId)}/resend`, post())
};

const problemText = (reason: unknown) => webhookErrorText(errorCode(reason), reason instanceof ApiError ? errorStatus(reason) : reason instanceof TypeError ? null : 0, reason instanceof ApiError ? reason.message : null, retryAfterSeconds(reason));

// ---------------------------------------------------------------- the data

export type WebhooksState = { data: ChannelWebhooksResponse | null; error: string | null; reload: () => void };

/** The channel's webhooks (managers) or its outgoing hosts (everyone), loaded with the details sheet. */
export function useChannelWebhooks(channelId: string, version: unknown): WebhooksState {
  const [data, setData] = useState<ChannelWebhooksResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    webhooksApi.list(channelId).then((result) => { if (live) { setData(result); setError(null); } }, (reason) => { if (live) setError(problemText(reason)); });
    return () => { live = false; };
  }, [channelId, attempt, version]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { data, error, reload };
}

/** The dialogs the section opens over the details sheet. */
export type HookDialog =
  | { kind: "create"; direction: WebhookDirection }
  | { kind: "rename" | "rotate" | "revoke" | "edit" | "log"; webhook: WebhookView };

/** Which dialogs Forward may show again after Back closed them (never a shown-once screen, never a confirm). */
const reopenable = (dialog: HookDialog) => dialog.kind === "create" || dialog.kind === "edit" || dialog.kind === "log";

/** Per channel, what Forward reopens over the details sheet (it outlives the sheet's remount, D478). */
const reopenMemories = new Map<string, MutableRefObject<LayerReopenMemory<HookDialog>>>();
export function useHookDialogReopen(channelId: string, show: (dialog: HookDialog) => void) {
  if (!reopenMemories.has(channelId)) reopenMemories.set(channelId, { current: newLayerReopenMemory<HookDialog>() });
  const memory = reopenMemories.get(channelId)!;
  const layer = useLayerReopen(show, memory);
  return {
    open: (dialog: HookDialog) => { if (reopenable(dialog)) layer.open(dialog); else { memory.current.last = null; show(dialog); } },
    reopen: layer.reopen
  };
}
/** Tests: forget what Forward would reopen. */
export const resetIntegrationsForTests = () => reopenMemories.clear();

// ---------------------------------------------------------------- the section

export function IntegrationsSection({ channel, state, admin, onDialog, onOpenSettings, labelId }: {
  channel: ChannelView;
  state: WebhooksState;
  admin: boolean;
  onDialog: (dialog: HookDialog) => void;
  onOpenSettings?: () => void;
  labelId: string;
}) {
  const { data, error } = state;
  const hosts = data?.outgoing.hosts ?? channel.outgoing?.hosts ?? [];
  const [rowNote, setRowNote] = useState<{ id: string; text: string; error?: boolean } | null>(null);
  const run = async (webhook: WebhookView, action: () => Promise<unknown>, done: string) => {
    setRowNote(null);
    try { await action(); setRowNote({ id: webhook.id, text: done }); state.reload(); } catch (reason) { setRowNote({ id: webhook.id, text: problemText(reason), error: true }); }
  };
  return <section className="msg-details-section msg-integrations" aria-labelledby={labelId}>
    <div className="msg-section-head"><h3 id={labelId} className="msg-section-label">Integrations</h3></div>
    {error && !data ? <p className="file-dialog-error" role="alert">{error}</p>
      : !data ? <p className="msg-muted" role="status">Loading…</p>
        : !data.canManage ? <p className="msg-hook-summary">{membersSummary(hosts)}{hosts.length > 2 && <span className="msg-hook-hosts">{hosts.join(", ")}</span>}</p>
          : <>
            <p className="msg-hook-summary">{managersSummary(data.webhooks, hosts)}{hosts.length > 2 && <span className="msg-hook-hosts">{hosts.join(", ")}</span>}</p>
            {(["incoming", "outgoing"] as const).map((direction) => <HookGroup key={direction} direction={direction} channel={channel} webhooks={data.webhooks.filter((hook) => hook.direction === direction)}
              on={data.switches[direction]} admin={admin} switches={data.switches} onDialog={onDialog} onOpenSettings={onOpenSettings} rowNote={rowNote} run={run} />)}
          </>}
  </section>;
}

function HookGroup({ direction, channel, webhooks, on, admin, switches, onDialog, onOpenSettings, rowNote, run }: {
  direction: WebhookDirection; channel: ChannelView; webhooks: WebhookView[]; on: boolean; admin: boolean; switches: { incoming: boolean; outgoing: boolean };
  onDialog: (dialog: HookDialog) => void; onOpenSettings?: () => void; rowNote: { id: string; text: string; error?: boolean } | null;
  run: (webhook: WebhookView, action: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const incoming = direction === "incoming";
  const archived = Boolean(channel.archivedAt);
  return <div className="msg-hook-group">
    <div className="msg-hook-group-head">
      <span className="msg-hook-group-title">{incoming ? "Incoming webhooks" : "Outgoing webhooks"}</span>
      <span className="msg-hook-group-help">{incoming ? "Other tools post into this channel." : "This channel's messages are sent to another service."}</span>
    </div>
    {webhooks.length > 0 && <ul className="msg-hook-list">
      {webhooks.map((webhook) => <HookRow key={webhook.id} webhook={webhook} switches={switches} archived={archived} onDialog={onDialog} note={rowNote?.id === webhook.id ? rowNote : null} run={run} />)}
    </ul>}
    {!on ? <p className="msg-hook-off" role="note">{switchOffText(direction, admin)}{admin && onOpenSettings && <> <button type="button" className="msg-broadcast-link" onClick={onOpenSettings}>Open Settings → Workspace</button></>}</p>
      : archived ? null
        : <button type="button" className="msg-button msg-hook-add" onClick={() => onDialog({ kind: "create", direction })}><Plus aria-hidden="true" />{incoming ? "Add incoming webhook" : "Add outgoing webhook"}</button>}
  </div>;
}

function HookRow({ webhook, switches, archived, onDialog, note, run }: {
  webhook: WebhookView; switches: { incoming: boolean; outgoing: boolean }; archived: boolean; onDialog: (dialog: HookDialog) => void;
  note: { text: string; error?: boolean } | null; run: (webhook: WebhookView, action: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  const state = webhookStateLabel(webhook, switches);
  const incoming = webhook.direction === "incoming";
  const on = switches[webhook.direction];
  const pause = webhook.paused
    ? { id: "resume", label: "Resume", icon: Play, disabled: !on || archived, onSelect: () => { void run(webhook, () => webhooksApi.update(webhook.id, { paused: false }), "Resumed."); } }
    : { id: "pause", label: "Pause", icon: Pause, disabled: archived, onSelect: () => { void run(webhook, () => webhooksApi.update(webhook.id, { paused: true }), "Paused."); } };
  const items: MoreMenuItem[] = incoming ? [
    { id: "rename", label: "Rename…", icon: Pencil, disabled: archived, onSelect: () => onDialog({ kind: "rename", webhook }) },
    { id: "mention", label: webhook.allowChannelMention ? "Stop allowing @channel" : "Allow @channel", icon: AtSign, disabled: archived,
      onSelect: () => { void run(webhook, () => webhooksApi.update(webhook.id, { allowChannelMention: !webhook.allowChannelMention }), webhook.allowChannelMention ? "It can no longer notify everyone." : "It may now use @channel."); } },
    pause,
    { id: "rotate", label: "New URL…", icon: RefreshCw, disabled: !on || archived, onSelect: () => onDialog({ kind: "rotate", webhook }) },
    { id: "revoke", label: "Revoke…", icon: Trash2, danger: true, onSelect: () => onDialog({ kind: "revoke", webhook }) }
  ] : [
    { id: "edit", label: "Edit…", icon: Pencil, disabled: archived, onSelect: () => onDialog({ kind: "edit", webhook }) },
    { id: "test", label: "Send test", icon: Send, disabled: !on || archived || webhook.paused, onSelect: () => { void run(webhook, () => webhooksApi.test(webhook.id), "Test queued. It shows in the delivery log."); } },
    { id: "log", label: "Delivery log", icon: ScrollText, onSelect: () => onDialog({ kind: "log", webhook }) },
    pause,
    { id: "rotate", label: "New secret…", icon: RefreshCw, disabled: !on || archived, onSelect: () => onDialog({ kind: "rotate", webhook }) },
    { id: "revoke", label: "Remove…", icon: Trash2, danger: true, onSelect: () => onDialog({ kind: "revoke", webhook }) }
  ];
  const meta = incoming
    ? [incomingPrefixLabel(webhook.tokenPrefix), webhook.createdBy ? `added by ${webhook.createdBy.name}` : null, webhook.lastUsedAt ? `last used ${whenLabel(webhook.lastUsedAt)}` : "never used", webhook.allowChannelMention ? "may use @channel" : null]
    : [webhook.host, webhook.events.length === 3 ? "new, edited and deleted" : webhook.events.map((event) => EVENT_LABELS[event].replace(" messages", "").toLowerCase()).join(", "), webhook.words.length ? `only with: ${webhook.words.join(", ")}` : null, webhook.createdBy ? `added by ${webhook.createdBy.name}` : null];
  return <li className="msg-hook-row">
    <span className={`msg-hook-icon${incoming ? "" : " outgoing"}`} aria-hidden="true">{incoming ? <Webhook /> : <Send />}</span>
    <span className="msg-hook-text">
      <span className="msg-hook-name-line"><strong className="msg-hook-name">{webhook.name}</strong><span className={`msg-hook-state msg-hook-state-${state.tone}`}>{state.text}</span></span>
      <small className="msg-hook-meta">{meta.filter(Boolean).join(" · ")}</small>
      {note && <small className={note.error ? "msg-hook-note msg-hook-note-error" : "msg-hook-note"} role={note.error ? "alert" : "status"}>{note.text}</small>}
    </span>
    <MoreMenu label={`Actions for ${webhook.name}`} items={items} className="msg-hook-menu" />
  </li>;
}

// ---------------------------------------------------------------- the dialogs

export function IntegrationDialog({ channel, dialog, onClose, onChanged, reopen }: { channel: ChannelView; dialog: HookDialog; onClose: () => void; onChanged: () => void; reopen: (() => void) | null }) {
  switch (dialog.kind) {
    case "create": return <CreateDialog channel={channel} direction={dialog.direction} onClose={onClose} onChanged={onChanged} reopen={reopen} />;
    case "rename": return <RenameDialog webhook={dialog.webhook} onClose={onClose} onChanged={onChanged} />;
    case "rotate": return <RotateDialog webhook={dialog.webhook} onClose={onClose} onChanged={onChanged} />;
    case "revoke": return <RevokeDialog webhook={dialog.webhook} onClose={onClose} onChanged={onChanged} />;
    case "edit": return <EditDialog channel={channel} webhook={dialog.webhook} onClose={onClose} onChanged={onChanged} reopen={reopen} />;
    case "log": return <DeliveryLog webhook={dialog.webhook} onClose={onClose} reopen={reopen} />;
  }
}

/** What a step of a dialog may show once: the URL or the signing secret, kept only while that screen is open. */
type Shown = { kind: "url" | "secret"; value: string; name: string; rotated: boolean };

/**
 * Sends `request` without proof first: this session confirmed with Google lately (or the server finds
 * something wrong with the form first) and it is done, or it answers that it needs "Confirm it's you"
 * and the dialog shows that step.
 */
async function tryWithoutProof<T>(request: (proof: Reauth) => Promise<T>): Promise<{ done: T } | { reauth: true }> {
  try { return { done: await request({}) }; } catch (reason) {
    if (isReauthCode(errorCode(reason)) && errorCode(reason) !== "REAUTH_UNAVAILABLE") return { reauth: true };
    throw reason;
  }
}

/** "Confirm it's you": the app's shared fields; on success `run` does the action with the proof. */
function ReauthStep({ intro, submitLabel, danger = false, run, onBack, onBusy, children }: { intro: string; submitLabel: string; danger?: boolean; run: (proof: Reauth) => Promise<void>; onBack?: () => void; onBusy: (busy: boolean) => void; children?: ReactNode }) {
  const { account } = useAccountAuthLoader();
  const fields = useFieldErrors();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const twoFactor = account?.twoFactor ?? false;
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!account || busy) return;
    const form = new FormData(event.currentTarget);
    if (fields.show(event.currentTarget, reauthProblems(form, account, twoFactor))) return;
    if (!reauthReady(event.currentTarget, account)) { setExpired(true); setError("Confirm with Google first, then press the button again."); return; }
    setBusy(true); onBusy(true);
    setError(null);
    try { await run(reauthBody(form, account, twoFactor)); } catch (reason) {
      if (isGoogleReauthRequired(reason)) setExpired(true);
      setError(problemText(reason));
    } finally { setBusy(false); onBusy(false); }
  };
  return <form className="file-dialog-form msg-hook-form" onSubmit={(event) => { void submit(event); }} noValidate>
    <p className="msg-hook-reauth-intro"><ShieldCheck aria-hidden="true" /><span>{intro}</span></p>
    {children}
    {account ? <ReauthFields account={account} totpEnabled={twoFactor} errors={fields.errors} idPrefix="msg-hook-reauth" returnTo={typeof window === "undefined" ? "/messages" : window.location.pathname} disabled={busy} expired={expired} startable={false} />
      : <p className="file-dialog-hint" role="status">Loading…</p>}
    <FormError message={error} />
    <footer className="file-dialog-actions">
      {onBack && <button type="button" className="secondary-button" onClick={onBack} disabled={busy}><ArrowLeft aria-hidden="true" />Back</button>}
      <button type="submit" className={danger ? "danger-button" : "primary-button"} disabled={busy || !account || account.reauth === "none"}>{busy ? "Checking…" : submitLabel}</button>
    </footer>
  </form>;
}

/** The URL or secret, shown once, with Copy; "Done" (or closing, or Back) forgets it for good. */
function ShownOnce({ shown, onDone }: { shown: Shown; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const copy = () => {
    navigator.clipboard.writeText(shown.value).then(() => { setCopied(true); setCopyFailed(false); }, () => { setCopyFailed(true); fieldRef.current?.select(); });
  };
  const url = shown.kind === "url";
  return <div className="file-dialog-body msg-hook-shown">
    <p className="msg-hook-shown-lead"><Check aria-hidden="true" /><span>{url ? (shown.rotated ? `${shown.name} has a new URL. The old one stopped working.` : `${shown.name} is ready.`) : (shown.rotated ? `${shown.name} has a new signing secret. The old one stopped working.` : `${shown.name} is ready.`)}</span></p>
    <p className="msg-hook-once" role="note"><strong>{url ? "Copy the URL now." : "Copy the signing secret now."}</strong> This is the only time it is shown. Once you close this, it is gone{url ? ": anyone with the URL can post into the channel, so keep it like a password." : "."}</p>
    <label className="msg-hook-secret-label" htmlFor="msg-hook-secret">{url ? "Webhook URL" : "Signing secret"}</label>
    <textarea ref={fieldRef} id="msg-hook-secret" className="msg-hook-secret" readOnly value={shown.value} rows={url ? 3 : 2} spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
    <div className="msg-hook-copy-row">
      <button type="button" className="msg-button msg-button-primary msg-hook-copy" onClick={copy}><Copy aria-hidden="true" />{copied ? "Copied" : url ? "Copy URL" : "Copy secret"}</button>
      {copyFailed && <span className="file-dialog-error" role="alert">Copy failed. The text is selected: copy it with your keyboard.</span>}
    </div>
    {url ? <div className="msg-hook-howto">
      <p className="msg-hook-howto-title">How to use it</p>
      <p>Paste it where a tool asks for a "Slack webhook URL" (CI, monitoring, alerts): Slack-format messages work, with text, blocks and attachments. Or post JSON yourself:</p>
      <pre className="msg-hook-code"><code>{curlExample(shown.value)}</code></pre>
    </div> : <div className="msg-hook-howto">
      <p className="msg-hook-howto-title">Verifying deliveries</p>
      <p>Each request carries Standard Webhooks headers: <code>webhook-id</code>, <code>webhook-timestamp</code> and <code>webhook-signature</code>. Check the signature with any Standard Webhooks library using this secret, and refuse requests whose timestamp is more than 5 minutes old.</p>
    </div>}
    <footer className="file-dialog-actions">
      <button type="button" className="primary-button" onClick={onDone}>I've copied it</button>
    </footer>
  </div>;
}

/** A dialog's history layer: Back closes it; Forward shows it again only when `reopen` is given (never a shown-once screen). */
function HookModal({ title, eyebrow, onClose, busy, reopen, children, wide = false }: { title: string; eyebrow: string; onClose: () => void; busy: boolean; reopen: (() => void) | null; children: ReactNode; wide?: boolean }) {
  useHistoryDialogGuard(true, onClose, { blocked: busy, reopen });
  return <ModalDialog title={title} eyebrow={eyebrow} onClose={onClose} busy={busy} className={`msg-dialog msg-hook-dialog${wide ? " msg-hook-wide" : ""}`}>{children}</ModalDialog>;
}

function CreateDialog({ channel, direction, onClose, onChanged, reopen }: { channel: ChannelView; direction: WebhookDirection; onClose: () => void; onChanged: () => void; reopen: (() => void) | null }) {
  const incoming = direction === "incoming";
  const id = useId();
  const [step, setStep] = useState<"form" | "reauth">("form");
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [mention, setMention] = useState(false);
  const [url, setUrl] = useState("");
  const [urlTouched, setUrlTouched] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [events, setEvents] = useState<OutgoingEvent[]>(["message.created"]);
  const [words, setWords] = useState<string[]>([]);
  const [wordDraft, setWordDraft] = useState("");
  const [wordError, setWordError] = useState<string | null>(null);
  const destination = checkDestination(url);
  const body = () => incoming ? { direction, name: name.trim(), allowChannelMention: mention } : { direction, name: name.trim(), url: url.trim(), events, words: addWords(words, wordDraft).words };
  const finish = (result: { webhook: WebhookView; url?: string; secret?: string }) => {
    onChanged();
    const value = result.url ?? result.secret;
    if (value) setShown({ kind: result.url ? "url" : "secret", value, name: result.webhook.name, rotated: false });
    else onClose();
  };
  const formProblem = (): string | null => {
    if (!name.trim()) return "Give it a name, such as the tool that will use it.";
    if (!incoming && destination.problem) return destination.problem;
    if (!incoming && !events.length) return "Choose at least one kind of message to send.";
    return null;
  };
  const next = async () => {
    setUrlTouched(true);
    const problem = formProblem();
    if (problem) { setError(problem); return; }
    setBusy(true); setError(null); setUrlError(null);
    try {
      const outcome = await tryWithoutProof((proof) => webhooksApi.create(channel.id, { ...body(), ...proof }));
      if ("done" in outcome) finish(outcome.done); else setStep("reauth");
    } catch (reason) {
      if (errorCode(reason) === "URL_REFUSED" || errorCode(reason) === "URL_REQUIRED") setUrlError(problemText(reason)); else setError(problemText(reason));
    } finally { setBusy(false); }
  };
  // A shown-once screen is never offered again by Forward, and leaving it forgets the value.
  const title = shown ? (shown.kind === "url" ? "Copy the webhook URL" : "Copy the signing secret") : incoming ? "Add incoming webhook" : "Add outgoing webhook";
  return <HookModal title={title} eyebrow={`#${channel.name} · Integrations`} onClose={() => { setShown(null); onClose(); }} busy={busy} reopen={shown || step === "reauth" ? null : reopen} wide={Boolean(shown) || !incoming}>
    {shown ? <ShownOnce shown={shown} onDone={() => { setShown(null); onClose(); }} />
      : step === "reauth" ? <ReauthStep intro={incoming ? `Confirm it's you to create “${name.trim()}”. Its URL lets anyone who has it post into #${channel.name}.` : `Confirm it's you to start sending #${channel.name}'s messages to ${destination.host ?? "this address"}.`}
        submitLabel={incoming ? "Create webhook" : "Create webhook"} onBack={() => setStep("form")} onBusy={setBusy}
        run={async (proof) => {
          try { finish(await webhooksApi.create(channel.id, { ...body(), ...proof })); } catch (reason) {
            if (isReauthCode(errorCode(reason))) throw reason;
            // Something about the form (a name, the address, the limit): back to it, said there.
            setStep("form");
            if (errorCode(reason) === "URL_REFUSED") setUrlError(problemText(reason)); else setError(problemText(reason));
          }
        }} />
        : <form className="file-dialog-form msg-hook-form" noValidate onSubmit={(event) => { event.preventDefault(); void next(); }}>
          <label htmlFor={`${id}-name`}>Name</label>
          <input id={`${id}-name`} value={name} maxLength={80} autoFocus autoComplete="off" placeholder={incoming ? "e.g. Grafana alerts" : "e.g. Deploy log"} onChange={(event) => { setName(event.target.value); setError(null); }} />
          {incoming ? <>
            <p className="file-dialog-hint">It posts as this name with a BOT badge. Tools can show another name, but never a team member's.</p>
            <label className="msg-hook-check"><input type="checkbox" checked={mention} onChange={(event) => setMention(event.target.checked)} /><span><strong>May use @channel</strong><small>Its <code>&lt;!channel&gt;</code> notifies everyone in #{channel.name}. Off: it is shown as text and notifies nobody.</small></span></label>
          </> : <>
            <label htmlFor={`${id}-url`}>Send to</label>
            <input id={`${id}-url`} value={url} inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://hooks.example.com/nook" aria-invalid={(urlTouched && Boolean(destination.problem)) || Boolean(urlError) || undefined} aria-describedby={`${id}-url-hint`}
              onChange={(event) => { setUrl(event.target.value); setUrlError(null); setError(null); }} onBlur={() => setUrlTouched(Boolean(url))} />
            <p id={`${id}-url-hint`} className={urlError || (urlTouched && destination.problem) ? "file-dialog-error" : "file-dialog-hint"} role={urlError ? "alert" : undefined}>{urlError ?? (urlTouched && destination.problem ? destination.problem : "Each message is signed, so the receiver can check it came from this Nook.")}</p>
            <fieldset className="msg-hook-events">
              <legend>What to send</legend>
              {(["message.created", "message.updated", "message.deleted"] as const).map((event) => <label key={event} className="msg-hook-check"><input type="checkbox" checked={events.includes(event)}
                onChange={(change) => setEvents((current) => change.target.checked ? [...current, event] : current.filter((item) => item !== event))} /><span><strong>{EVENT_LABELS[event]}</strong></span></label>)}
            </fieldset>
            <WordsField words={words} draft={wordDraft} error={wordError} onWords={setWords} onDraft={setWordDraft} onError={setWordError} id={`${id}-words`} />
            <p className="msg-hook-statement" role="note"><CircleAlert aria-hidden="true" /><span>{outgoingStatement(channel.name, destination.host)}</span></p>
          </>}
          <FormError message={error} />
          <footer className="file-dialog-actions">
            <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="primary-button" disabled={busy}>{busy ? "Checking…" : "Continue"}</button>
          </footer>
        </form>}
  </HookModal>;
}

/** "Only messages containing these words": chips, Enter or a comma adds, ≤ 10. Empty: every message. */
function WordsField({ id, words, draft, error, onWords, onDraft, onError }: { id: string; words: string[]; draft: string; error: string | null; onWords: (words: string[]) => void; onDraft: (draft: string) => void; onError: (error: string | null) => void }) {
  const add = () => {
    if (!draft.trim()) return;
    const result = addWords(words, draft);
    onWords(result.words);
    onError(result.problem);
    if (!result.problem) onDraft("");
  };
  return <div className="msg-hook-words">
    <label htmlFor={id}>Only messages containing these words <small>(optional)</small></label>
    <div className="msg-hook-chips" onClick={() => document.getElementById(id)?.focus()}>
      {words.map((word) => <span key={word} className="msg-hook-chip"><span>{word}</span><button type="button" aria-label={`Remove “${word}”`} title={`Remove “${word}”`} onClick={(event) => { event.stopPropagation(); onWords(words.filter((item) => item !== word)); onError(null); }}><X /></button></span>)}
      <input id={id} value={draft} autoComplete="off" spellCheck={false} disabled={words.length >= WORDS_MAX} placeholder={words.length >= WORDS_MAX ? "" : words.length ? "Add another" : "e.g. deploy, incident"}
        onChange={(event) => { onDraft(event.target.value); onError(null); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); }
          else if (event.key === "Backspace" && !draft && words.length) onWords(words.slice(0, -1));
        }} onBlur={add} />
    </div>
    <p className={error ? "file-dialog-error" : "file-dialog-hint"} role={error ? "alert" : undefined}>{error ?? (words.length ? `Only messages with ${words.length === 1 ? "this word" : "one of these words"} (whole words, any case) are sent.` : "Leave empty to send every message.")}</p>
  </div>;
}

function RenameDialog({ webhook, onClose, onChanged }: { webhook: WebhookView; onClose: () => void; onChanged: () => void }) {
  const [name, setName] = useState(webhook.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) { setError("Give it a name."); return; }
    setBusy(true); setError(null);
    try { await webhooksApi.update(webhook.id, { name: name.trim() }); onChanged(); onClose(); } catch (reason) { setError(problemText(reason)); setBusy(false); }
  };
  return <HookModal title="Rename webhook" eyebrow="Integrations" onClose={onClose} busy={busy} reopen={null}>
    <form className="file-dialog-form msg-hook-form" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label htmlFor="msg-hook-rename">Name</label>
      <input id="msg-hook-rename" value={name} maxLength={80} autoFocus onChange={(event) => { setName(event.target.value); setError(null); }} />
      <p className="file-dialog-hint">Messages it already posted keep the name they were posted with.</p>
      <FormError message={error} />
      <footer className="file-dialog-actions">
        <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </footer>
    </form>
  </HookModal>;
}

function RotateDialog({ webhook, onClose, onChanged }: { webhook: WebhookView; onClose: () => void; onChanged: () => void }) {
  const incoming = webhook.direction === "incoming";
  const [step, setStep] = useState<"ask" | "reauth">("ask");
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = (result: { url?: string; secret?: string }) => {
    onChanged();
    const value = result.url ?? result.secret;
    if (value) setShown({ kind: result.url ? "url" : "secret", value, name: webhook.name, rotated: true });
    else onClose();
  };
  const warning = incoming ? `The current URL stops working at once. Every tool that posts with it must get the new one.` : `The current signing secret stops working at once: the receiver must check signatures with the new one.`;
  const go = async () => {
    setBusy(true); setError(null);
    try { const outcome = await tryWithoutProof((proof) => webhooksApi.rotate(webhook.id, proof)); if ("done" in outcome) done(outcome.done); else setStep("reauth"); } catch (reason) { setError(problemText(reason)); } finally { setBusy(false); }
  };
  return <HookModal title={shown ? (shown.kind === "url" ? "Copy the new URL" : "Copy the new secret") : incoming ? `New URL for ${webhook.name}?` : `New secret for ${webhook.name}?`} eyebrow="Integrations"
    onClose={() => { setShown(null); onClose(); }} busy={busy} reopen={null} wide={Boolean(shown)}>
    {shown ? <ShownOnce shown={shown} onDone={() => { setShown(null); onClose(); }} />
      : step === "reauth" ? <ReauthStep intro={warning} submitLabel={incoming ? "Make a new URL" : "Make a new secret"} danger onBusy={setBusy} onBack={() => setStep("ask")} run={async (proof) => done(await webhooksApi.rotate(webhook.id, proof))} />
        : <div className="file-dialog-body msg-hook-ask">
          <p className="msg-hook-warning" role="note"><CircleAlert aria-hidden="true" /><span>{warning}</span></p>
          <FormError message={error} />
          <footer className="file-dialog-actions">
            <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className="danger-button" onClick={() => { void go(); }} disabled={busy} autoFocus>{busy ? "Checking…" : incoming ? "Make a new URL" : "Make a new secret"}</button>
          </footer>
        </div>}
  </HookModal>;
}

function RevokeDialog({ webhook, onClose, onChanged }: { webhook: WebhookView; onClose: () => void; onChanged: () => void }) {
  const incoming = webhook.direction === "incoming";
  const [step, setStep] = useState<"ask" | "reauth">("ask");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = incoming ? `Its URL stops working at once: tools that post with it get “not found”. Messages it already posted stay.` : `Nothing more is sent to ${webhook.host ?? "its address"}; deliveries waiting to be retried are dropped.`;
  const done = () => { onChanged(); onClose(); };
  const go = async () => {
    setBusy(true); setError(null);
    try { const outcome = await tryWithoutProof((proof) => webhooksApi.revoke(webhook.id, proof)); if ("done" in outcome) done(); else setStep("reauth"); } catch (reason) { setError(problemText(reason)); } finally { setBusy(false); }
  };
  const label = incoming ? "Revoke webhook" : "Remove webhook";
  return <HookModal title={incoming ? `Revoke ${webhook.name}?` : `Remove ${webhook.name}?`} eyebrow="Integrations" onClose={onClose} busy={busy} reopen={null}>
    {step === "reauth" ? <ReauthStep intro={text} submitLabel={label} danger onBusy={setBusy} onBack={() => setStep("ask")} run={async (proof) => { await webhooksApi.revoke(webhook.id, proof); done(); }} />
      : <div className="file-dialog-body msg-hook-ask">
        <p className="msg-hook-warning" role="note"><CircleAlert aria-hidden="true" /><span>{text} This cannot be undone.</span></p>
        <FormError message={error} />
        <footer className="file-dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="danger-button" onClick={() => { void go(); }} disabled={busy}>{busy ? "Checking…" : label}</button>
        </footer>
      </div>}
  </HookModal>;
}

function EditDialog({ channel, webhook, onClose, onChanged, reopen }: { channel: ChannelView; webhook: WebhookView; onClose: () => void; onChanged: () => void; reopen: (() => void) | null }) {
  const id = useId();
  const [step, setStep] = useState<"form" | "reauth">("form");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(webhook.name);
  const [url, setUrl] = useState(webhook.url ?? "");
  const [urlError, setUrlError] = useState<string | null>(null);
  const [events, setEvents] = useState<OutgoingEvent[]>(webhook.events);
  const [words, setWords] = useState<string[]>(webhook.words);
  const [wordDraft, setWordDraft] = useState("");
  const [wordError, setWordError] = useState<string | null>(null);
  const destination = checkDestination(url);
  const newAddress = url.trim() !== (webhook.url ?? "");
  const body = () => ({ name: name.trim(), events, words: addWords(words, wordDraft).words, ...(newAddress ? { url: url.trim() } : {}) });
  const done = () => { onChanged(); onClose(); };
  const save = async () => {
    if (!name.trim()) { setError("Give it a name."); return; }
    if (destination.problem) { setUrlError(destination.problem); return; }
    if (!events.length) { setError("Choose at least one kind of message to send."); return; }
    setBusy(true); setError(null); setUrlError(null);
    try { const outcome = await tryWithoutProof((proof) => webhooksApi.update(webhook.id, { ...body(), ...proof })); if ("done" in outcome) done(); else setStep("reauth"); } catch (reason) {
      if (errorCode(reason) === "URL_REFUSED") setUrlError(problemText(reason)); else setError(problemText(reason));
    } finally { setBusy(false); }
  };
  return <HookModal title={`Edit ${webhook.name}`} eyebrow={`#${channel.name} · Integrations`} onClose={onClose} busy={busy} reopen={step === "reauth" ? null : reopen} wide>
    {step === "reauth" ? <ReauthStep intro={`Confirm it's you to send #${channel.name}'s messages to ${destination.host ?? "the new address"}.`} submitLabel="Save" onBusy={setBusy} onBack={() => setStep("form")}
      run={async (proof) => {
        try { await webhooksApi.update(webhook.id, { ...body(), ...proof }); done(); } catch (reason) {
          if (isReauthCode(errorCode(reason))) throw reason;
          setStep("form");
          if (errorCode(reason) === "URL_REFUSED") setUrlError(problemText(reason)); else setError(problemText(reason));
        }
      }} />
      : <form className="file-dialog-form msg-hook-form" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} value={name} maxLength={80} onChange={(event) => { setName(event.target.value); setError(null); }} />
        <label htmlFor={`${id}-url`}>Send to</label>
        <input id={`${id}-url`} value={url} inputMode="url" autoComplete="off" spellCheck={false} aria-invalid={Boolean(urlError) || undefined} onChange={(event) => { setUrl(event.target.value); setUrlError(null); }} />
        <p className={urlError ? "file-dialog-error" : "file-dialog-hint"} role={urlError ? "alert" : undefined}>{urlError ?? (newAddress ? "A new address asks you to confirm it's you." : "Changing the address asks you to confirm it's you.")}</p>
        <fieldset className="msg-hook-events">
          <legend>What to send</legend>
          {(["message.created", "message.updated", "message.deleted"] as const).map((event) => <label key={event} className="msg-hook-check"><input type="checkbox" checked={events.includes(event)}
            onChange={(change) => setEvents((current) => change.target.checked ? [...current, event] : current.filter((item) => item !== event))} /><span><strong>{EVENT_LABELS[event]}</strong></span></label>)}
        </fieldset>
        <WordsField words={words} draft={wordDraft} error={wordError} onWords={setWords} onDraft={setWordDraft} onError={setWordError} id={`${id}-words`} />
        <p className="msg-hook-statement" role="note"><CircleAlert aria-hidden="true" /><span>{outgoingStatement(channel.name, destination.host)}</span></p>
        <FormError message={error} />
        <footer className="file-dialog-actions">
          <button type="button" className="secondary-button" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </footer>
      </form>}
  </HookModal>;
}

/** The delivery log: no content, 7 days, newest first; Send again; refreshes every 10 s while open and visible. */
function DeliveryLog({ webhook, onClose, reopen }: { webhook: WebhookView; onClose: () => void; reopen: (() => void) | null }) {
  const [rows, setRows] = useState<DeliveryView[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rowNote, setRowNote] = useState<{ id: string; text: string; error: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const pages = useRef(1);
  const load = useCallback(async (more: string | null) => {
    try {
      const page = await webhooksApi.deliveries(webhook.id, more);
      setRows((current) => more && current ? [...current, ...page.deliveries.filter((row) => !current.some((item) => item.id === row.id))] : page.deliveries);
      setCursor(page.nextCursor);
      setError(null);
      setNow(Date.now());
    } catch (reason) { setError(problemText(reason)); }
  }, [webhook.id]);
  // The first page now; then, while open and the tab is visible, the first page again every 10 s (pages after it stay).
  useEffect(() => {
    void load(null);
    const tick = () => { if (document.visibilityState === "visible") void refreshFirst(); };
    const refreshFirst = async () => {
      try {
        const page = await webhooksApi.deliveries(webhook.id, null);
        setRows((current) => current && pages.current > 1 ? [...page.deliveries, ...current.filter((row) => !page.deliveries.some((item) => item.id === row.id))] : page.deliveries);
        if (pages.current <= 1) setCursor(page.nextCursor);
        setNow(Date.now());
      } catch { /* the next tick tries again */ }
    };
    const timer = window.setInterval(tick, DELIVERY_POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refreshFirst(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [load, webhook.id]);
  const resend = async (delivery: DeliveryView) => {
    setRowNote(null);
    try {
      const { delivery: fresh } = await webhooksApi.resend(delivery.id);
      setRows((current) => current ? [fresh, ...current] : [fresh]);
      setRowNote({ id: fresh.id, text: "Queued to send again.", error: false });
    } catch (reason) { setRowNote({ id: delivery.id, text: problemText(reason), error: true }); }
  };
  return <HookModal title="Delivery log" eyebrow={webhook.name} onClose={onClose} busy={false} reopen={reopen} wide>
    <div className="file-dialog-body msg-hook-log">
      <p className="file-dialog-hint">The last 7 days of deliveries to {webhook.host ?? "its address"}: when, what, and how it went. Message content is not kept here.</p>
      {error && <p className="file-dialog-error" role="alert">{error}</p>}
      {!rows ? (error ? null : <p className="msg-muted" role="status">Loading…</p>)
        : !rows.length ? <p className="msg-hook-log-empty" role="status">Nothing sent in the last 7 days. Use Send test from the webhook's menu to try it.</p>
          : <ul className="msg-hook-log-list">
            {rows.map((delivery) => {
              const status = deliveryStatusLabel(delivery, now, webhook.paused || !webhook.active);
              return <li key={delivery.id} className="msg-hook-log-row">
                <time dateTime={delivery.createdAt} title={fullTimeLabel(delivery.createdAt)}>{whenLabel(delivery.createdAt)}</time>
                <span className="msg-hook-log-event">{DELIVERY_EVENT_LABELS[delivery.type]}</span>
                <span className={`msg-hook-log-status msg-hook-log-${status.tone}`}>{status.text}</span>
                <span className="msg-hook-log-attempts">{delivery.attempts === 1 ? "1 attempt" : `${delivery.attempts} attempts`}</span>
                {(delivery.status === "sent" || delivery.status === "failed" || delivery.status === "dead") && <button type="button" className="msg-button msg-hook-resend" onClick={() => { void resend(delivery); }}><RefreshCw aria-hidden="true" />Send again</button>}
                {rowNote?.id === delivery.id && <small className={rowNote.error ? "msg-hook-note msg-hook-note-error" : "msg-hook-note"} role={rowNote.error ? "alert" : "status"}>{rowNote.text}</small>}
              </li>;
            })}
          </ul>}
      {cursor && rows && rows.length > 0 && <button type="button" className="msg-button msg-more" onClick={() => { pages.current += 1; void load(cursor); }}>Show older</button>}
    </div>
    <footer className="file-dialog-actions"><button type="button" className="secondary-button" onClick={onClose}>Close</button></footer>
  </HookModal>;
}

