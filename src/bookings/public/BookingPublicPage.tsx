import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, CalendarPlus, Clock, MapPin, Phone, Video, Users, PencilLine, CircleHelp } from "lucide-react";
import { PublicDone, PublicNotFound, PublicPageShell } from "../../public/PublicPageShell";
import { QuestionRenderer } from "../../ui/questions/QuestionRenderer";
import { appName } from "../../appName";
import { SlotPicker } from "../SlotPicker";
import { dayLabel, durationLabel, keepTimeTogether, moveToLabel, publicWhenOr, timeLabel, viewerZone, type SlotDays } from "../api";
import { HONEYPOT_FIELD } from "../../../shared/publicPages";
import { bookingPrefillFrom, endsOnLaterDate, type LocationKind, type PublicTypeSummary } from "../../../shared/bookings";
import type { Answers, QuestionSet } from "../../../shared/questions";
import "./bookingPublic.css";

/**
 * Public booking pages (§D.6 UI, §B.8): `/p/book/<handle>` (the host and their types),
 * `/p/book/<handle>/<slug>` and `/p/book/link/<token>` (pick a date and time in your zone, your
 * details and the intake questions, then the confirmation with "Add to calendar" and the manage
 * link), `/p/book/manage/<token>` (the booking, Reschedule, Cancel). No session; one 404 for
 * anything that does not open. Single-column steps at 375 px.
 */

type Meta = { appName: string; workspaceName: string; logoUrl: string | null; renderNonce?: string };
type Host = { name: string; welcome: string; handle: string | null; tz: string };
type TypePage = { meta: Meta; host: Host; type: PublicTypeSummary & { locationLabel: string; location: string; needsLocation: boolean; confirm: "auto" | "manual" }; questions: QuestionSet | null; verifyEmail: boolean; mail: boolean };
type Confirmation = { status: string; mailQueued: boolean; manageUrl: string; booking: { typeTitle: string; hostName: string; start: string; end: string; tz: string; when: string; location: string; locationKind: LocationKind } };
type ManageView = { meta: Meta; booking: { typeTitle: string; hostName: string; start: string; end: string; durationMin: number; tz: string; when: string; status: string; location: string; locationKind: LocationKind; locationLabel: string; bookerName: string; guests: string[]; cancelReason: string | null }; canCancel: boolean; canReschedule: boolean; color: string | null; manageUrl?: string };

class PublicError extends Error { constructor(message: string, readonly status: number, readonly code?: string, readonly body?: Record<string, unknown>) { super(message); } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/public${path}`, { ...init, credentials: "omit", referrerPolicy: "no-referrer", headers: init.body ? { "Content-Type": "application/json" } : undefined });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new PublicError(typeof body.error === "string" ? body.error : "Something went wrong", response.status, typeof body.code === "string" ? body.code : undefined, body);
  return body as T;
}

/**
 * Whether a refused submission spent the page's render nonce (D1121): every refusal after the nonce
 * check does (the time was taken, the answers need fixing, a link was used, a cap was hit). Only "too
 * fast" keeps it: that nonce is unspent and older than a fresh one, so nearer the minimum fill time.
 */
function renewsNonce(error: unknown) {
  return !(error instanceof PublicError && error.code === "TOO_FAST");
}

const LOCATION_ICONS: Record<LocationKind, typeof Video> = { video_link: Video, phone: Phone, in_person: MapPin, custom: PencilLine, ask: CircleHelp };

export default function BookingPublicPage({ path }: { path: string; search: string }) {
  const parts = path.split("/").filter(Boolean).slice(2).map(decodeURIComponent);
  if (parts[0] === "manage" && parts[1]) return <ManagePage token={parts[1]} />;
  if (parts[0] === "link" && parts[1]) return <TypePageView base={`/book/link/${encodeURIComponent(parts[1])}`} />;
  if (parts.length === 1) return <ProfilePage handle={parts[0]!} />;
  if (parts.length === 2) return <TypePageView base={`/book/${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!)}`} />;
  return <PublicNotFound appName={appName()} />;
}

function useLoad<T>(load: () => Promise<T>, key: string) {
  const [state, setState] = useState<{ data: T | null; error: PublicError | null }>({ data: null, error: null });
  useEffect(() => {
    let live = true;
    setState({ data: null, error: null });
    load().then((data) => live && setState({ data, error: null })).catch((error: unknown) => live && setState({ data: null, error: error instanceof PublicError ? error : new PublicError("Could not load the page", 0) }));
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state;
}

function Loading() {
  return <div className="ui-public" aria-busy="true"><p role="status" className="ui-visually-hidden">Loading…</p></div>;
}

function Shell({ meta, accent, children, title }: { meta: Meta; accent?: string | null; children: ReactNode; title?: string }) {
  return <PublicPageShell workspaceName={meta.workspaceName} logoUrl={meta.logoUrl} appName={meta.appName} width="booking" accent={accent} title={title}
    footer={<p>Times are shown in your time zone. Your details go only to the host.</p>}>{children}</PublicPageShell>;
}

function ProfilePage({ handle }: { handle: string }) {
  const { data, error } = useLoad(() => call<{ meta: Meta; host: Host; types: PublicTypeSummary[] }>(`/book/${encodeURIComponent(handle)}`), handle);
  if (error) return <PublicNotFound appName={appName()} />;
  if (!data) return <Loading />;
  return <Shell meta={data.meta}>
    <header className="bk-pub-host">
      <span className="bk-pub-avatar" aria-hidden="true">{data.host.name.trim()[0]?.toUpperCase() ?? "?"}</span>
      <div><h1 className="ui-public-title">{data.host.name}</h1>{data.host.welcome && <p className="ui-public-text">{data.host.welcome}</p>}</div>
    </header>
    {data.types.length === 0 ? <p className="ui-public-text">There is nothing to book here right now.</p>
      : <ul className="bk-pub-types">
        {data.types.map((type) => {
          const Icon = LOCATION_ICONS[type.locationKind];
          return <li key={type.slug}><a href={`/p/book/${encodeURIComponent(handle)}/${encodeURIComponent(type.slug)}`} rel="noreferrer" style={{ "--type-color": type.color } as React.CSSProperties}>
            <strong>{type.title}</strong>
            {type.description && <span className="bk-pub-desc">{type.description}</span>}
            <span className="bk-pub-meta"><Clock aria-hidden="true" />{type.durations.map(durationLabel).join(" · ")}<Icon aria-hidden="true" /></span>
          </a></li>;
        })}
      </ul>}
  </Shell>;
}

const longWhen = (iso: string, tz: string) => new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
/** The chosen start; a call that ends on a later date in the viewer's zone shows that end too (D1757). */
function chosenLabel(start: string, duration: number, tz: string) {
  const end = new Date(Date.parse(start) + duration * 60_000).toISOString();
  if (!endsOnLaterDate(start, end, tz)) return keepTimeTogether(longWhen(start, tz));
  // Both ends as "Thursday 24 December, 23:30" (the clock's own style, so 00:30 and not 0:30).
  const at = (iso: string) => `${dayLabel(iso, tz, { weekday: "long", day: "numeric", month: "long" })}, ${keepTimeTogether(timeLabel(iso, tz))}`;
  return `${at(start)} – ${at(end)}`;
}

function TypeSummary({ page, duration, start, tz }: { page: TypePage; duration: number; start?: string | null; tz: string }) {
  const Icon = LOCATION_ICONS[page.type.locationKind];
  return <aside className="bk-pub-summary">
    <p className="bk-pub-hostname">{page.host.name}</p>
    <h1 className="ui-public-title">{page.type.title}</h1>
    <ul className="bk-pub-facts">
      <li><Clock aria-hidden="true" />{durationLabel(duration)}</li>
      <li><Icon aria-hidden="true" />{page.type.location || page.type.locationLabel}</li>
      {start && <li className="bk-pub-chosen"><CalendarPlus aria-hidden="true" />{chosenLabel(start, duration, tz)}</li>}
    </ul>
    {page.type.description && <p className="ui-public-text bk-pub-description">{page.type.description}</p>}
    {page.type.confirm === "manual" && <p className="bk-pub-note">The host confirms each request.</p>}
  </aside>;
}

/** The booking step this history entry holds (D1759), if any, with the chosen length. */
type StepState = { bkStep?: string; start?: string; done?: Confirmation; picked?: string; tz?: string; duration?: number } | null;

const isZone = (value: unknown): value is string => {
  if (typeof value !== "string" || !value) return false;
  try { new Intl.DateTimeFormat(undefined, { timeZone: value }); return true; } catch { return false; }
};
const isInstant = (value: unknown): value is string => typeof value === "string" && Number.isFinite(Date.parse(value));
const isText = (value: unknown): value is string => typeof value === "string";
const isConfirmation = (value: unknown): value is Confirmation => {
  if (!value || typeof value !== "object") return false;
  const done = value as Record<string, unknown>;
  const booking = done.booking as Record<string, unknown> | null | undefined;
  return isText(done.status) && typeof done.mailQueued === "boolean" && isText(done.manageUrl) && !!booking && typeof booking === "object"
    && isText(booking.typeTitle) && isText(booking.hostName) && isInstant(booking.start) && isInstant(booking.end) && isZone(booking.tz)
    && isText(booking.when) && isText(booking.location) && isText(booking.locationKind) && Object.hasOwn(LOCATION_ICONS, booking.locationKind);
};

/**
 * What a history entry says about the booking flow, checked field by field: an entry is the
 * browser's to keep (and anything on the page can write one), so a field of the wrong type or shape
 * (a zone Intl does not know, a start that is not a time, a confirmation missing its booking) is
 * dropped and the page falls back to the plain picker instead of throwing.
 */
export function readStepState(raw: unknown): StepState {
  if (!raw || typeof raw !== "object") return null;
  const state = raw as Record<string, unknown>;
  const out: NonNullable<StepState> = {};
  if (typeof state.bkStep === "string") out.bkStep = state.bkStep;
  if (isInstant(state.start)) out.start = state.start;
  if (isInstant(state.picked)) out.picked = state.picked;
  if (isZone(state.tz)) out.tz = state.tz;
  if (typeof state.duration === "number" && Number.isInteger(state.duration) && state.duration > 0) out.duration = state.duration;
  if (isConfirmation(state.done)) out.done = state.done;
  return out;
}
const historyStep = (): StepState => typeof window === "undefined" ? null : readStepState(window.history.state);

function TypePageView({ base }: { base: string }) {
  const { data, error } = useLoad(() => call<TypePage>(base), base);
  // Every entry carries the chosen zone, and the picker's own entry the picked time, so Back after a reload (or
  // after leaving and coming Forward) reopens the picker on the picked day in the chosen zone.
  const [tz, setTz] = useState(() => historyStep()?.tz ?? viewerZone());
  // The chosen length rides in every entry too, so a reload on the form books the length picked, not the first one.
  const [duration, setDuration] = useState<number | null>(() => historyStep()?.duration ?? null);
  // A reload on the details entry opens the form again for that time (the server re-checks it on booking).
  // The confirmation is kept in its entry, so Forward to it after the page was reloaded shows it again.
  const [start, setStart] = useState<string | null>(() => historyStep()?.bkStep === "details" ? historyStep()?.start ?? null : historyStep()?.bkStep === "pick" ? historyStep()?.picked ?? null : null);
  const [done, setDone] = useState<Confirmation | null>(() => historyStep()?.bkStep === "done" ? historyStep()?.done ?? null : null);
  const [step, setStep] = useState<"pick" | "details" | "verify" | "done">(() => historyStep()?.bkStep === "done" && historyStep()?.done ? "done" : historyStep()?.bkStep === "details" && historyStep()?.start ? "details" : "pick");
  const [verify, setVerify] = useState<{ id: string } | null>(null);
  // Each step is one history entry (D1759): picking a time pushes the details step, so Back returns to the
  // times and Forward to the form; the confirmation replaces the form's entry, so Back never re-opens a
  // sent form (and nothing is sent again: the form only posts on its button).
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const state = readStepState(event.state);
      if (state?.tz) setTz(state.tz);
      setDuration(state?.duration ?? null);
      if (state?.bkStep === "details" && state.start) { setStart(state.start); setStep("details"); }
      else if (state?.bkStep === "done" && state.done) { setDone(state.done); setStep("done"); }
      else {
        if (state?.bkStep === "pick" && state.picked) setStart(state.picked);
        setStep("pick");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  // The entry keeps the manage link (its token) only when no email carries it (D1762): without mail the page
  // itself is the visitor's only copy, so losing it on Back, Forward or reload would strand them.
  const finish = (result: Confirmation) => { setDone(result); setStep("done"); window.history.replaceState({ ...(window.history.state ?? {}), bkStep: "done", done: result.mailQueued ? { ...result, manageUrl: "" } : result }, ""); };
  if (error) return <PublicNotFound appName={appName()} />;
  if (!data) return <Loading />;
  // A length the type no longer offers (or an entry from elsewhere) falls back to the first one.
  const minutes = duration !== null && data.type.durations.includes(duration) ? duration : data.type.durations[0]!;
  const load = (from: string, to: string, zone: string) => call<SlotDays>(`${base}/slots?${new URLSearchParams({ from, to, tz: zone, duration: String(minutes) })}`);

  // "Book another time": the picker on a fresh entry, so a reload or Back-then-Forward there shows the picker, not the old confirmation.
  const another = () => {
    setDone(null);
    setStart(null);
    setStep("pick");
    window.history.pushState({ bkStep: "pick", tz, duration: minutes }, "");
  };
  if (step === "done" && done) return <Shell meta={data.meta} accent={data.type.color}><Confirmed done={done} mail={data.mail} onAnother={another} /></Shell>;
  return <Shell meta={data.meta} accent={data.type.color}>
    <div className={`bk-pub-layout ${step}`}>
      <TypeSummary page={data} duration={minutes} start={step === "pick" ? null : start} tz={tz} />
      <section className="bk-pub-main" aria-label={step === "pick" ? "Choose a time" : "Your details"}>
        {step === "pick" && <>
          {data.type.durations.length > 1 && <div className="bk-pub-durations" role="radiogroup" aria-label="Length">
            {data.type.durations.map((value) => <button key={value} type="button" role="radio" aria-checked={value === minutes} className={value === minutes ? "selected" : ""} onClick={() => {
              setDuration(value);
              setStart(null);
              window.history.replaceState({ ...(window.history.state ?? {}), picked: undefined, duration: value }, "");
            }}>{durationLabel(value)}</button>)}
          </div>}
          <SlotPicker key={`${minutes}`} load={load} tz={tz} onTz={setTz} picked={start} duration={minutes} onPick={(iso) => {
            setStart(iso);
            setStep("details");
            window.history.replaceState({ ...(window.history.state ?? {}), bkStep: "pick", picked: iso, tz, duration: minutes }, "");
            window.history.pushState({ ...(window.history.state ?? {}), bkStep: "details", start: iso, tz, duration: minutes }, "");
          }} />
        </>}
        {step === "details" && start && <Details page={data} base={base} start={start} duration={minutes} tz={tz} onBack={() => window.history.back()}
          onDone={finish} onVerify={(id) => { setVerify({ id }); setStep("verify"); }} />}
        {step === "verify" && verify && <Verify base={base} id={verify.id} onDone={finish} />}
      </section>
    </div>
  </Shell>;
}

function Details({ page, base, start, duration, tz, onBack, onDone, onVerify }: { page: TypePage; base: string; start: string; duration: number; tz: string; onBack: () => void; onDone: (result: Confirmation) => void; onVerify: (id: string) => void }) {
  // A link from Contacts (C20, D1058) prefills the two fields; the booker can change them.
  const [prefill] = useState(() => bookingPrefillFrom(typeof window === "undefined" ? "" : window.location.search));
  const [name, setName] = useState(prefill.name);
  const [email, setEmail] = useState(prefill.email);
  const [guests, setGuests] = useState("");
  const [location, setLocation] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [answers, setAnswers] = useState<Answers>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The render nonce is single use: a refused booking (time taken, answers to fix) fetches a fresh one for the next try (D1121).
  const [nonce, setNonce] = useState(page.meta.renderNonce);
  const questions = page.questions && page.questions.questions.length ? page.questions : null;

  const submit = async (checked: Answers) => {
    const problems: Record<string, string> = {};
    if (!name.trim()) problems.name = "Enter your name";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) problems.email = "Enter an email address";
    if (page.type.needsLocation && !location.trim()) problems.location = page.type.locationKind === "phone" ? "Enter the number to call" : "Tell the host where to meet";
    const guestList = guests.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
    if (guestList.length > 10 || guestList.some((guest) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guest))) problems.guests = "Up to 10 email addresses, separated by commas";
    setErrors(problems);
    if (Object.keys(problems).length) return;
    setSending(true);
    setFailure(null);
    try {
      const result = await call<Confirmation & { status: string; verificationId?: string }>(`${base}/bookings`, { method: "POST", body: JSON.stringify({
        start, duration, tz, name: name.trim(), email: email.trim(), guests: guestList, location: page.type.needsLocation ? location.trim() : null, answers: checked,
        nonce, [HONEYPOT_FIELD]: honeypot
      }) });
      if (result.status === "verify" && result.verificationId) onVerify(result.verificationId);
      else onDone(result);
    } catch (error) {
      if (renewsNonce(error)) void call<TypePage>(base).then((fresh) => setNonce(fresh.meta.renderNonce), () => undefined);
      if (error instanceof PublicError && error.code === "INVALID_ANSWERS" && error.body?.errors) setErrors(error.body.errors as Record<string, string>);
      setFailure(error instanceof PublicError && error.code === "SLOT_TAKEN" ? "That time was just taken. Go back and choose another." : error instanceof Error ? error.message : "Could not book");
    } finally {
      setSending(false);
    }
  };

  const fields = <div className="bk-pub-fields">
    <button type="button" className="bk-pub-back" onClick={onBack}><ArrowLeft aria-hidden="true" />Change the time</button>
    <Field label="Your name" error={errors.name}><input autoComplete="name" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(errors.name)} autoFocus /></Field>
    <Field label="Email" error={errors.email}><input type="email" autoComplete="email" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} aria-invalid={Boolean(errors.email)} /></Field>
    {page.type.needsLocation && <Field label={page.type.locationKind === "phone" ? "Phone number to call" : "Where should you meet?"} error={errors.location}>
      <input type={page.type.locationKind === "phone" ? "tel" : "text"} maxLength={500} value={location} onChange={(event) => setLocation(event.target.value)} aria-invalid={Boolean(errors.location)} /></Field>}
    <Field label="Guests (optional)" hint="Email addresses, separated by commas" error={errors.guests}><input value={guests} onChange={(event) => setGuests(event.target.value)} aria-invalid={Boolean(errors.guests)} /></Field>
    <div className="bk-pub-trap" aria-hidden="true"><label>Website<input tabIndex={-1} autoComplete="off" value={honeypot} onChange={(event) => setHoneypot(event.target.value)} name={HONEYPOT_FIELD} /></label></div>
    {failure && <p className="bk-pub-error" role="alert">{failure}</p>}
  </div>;

  const label = page.type.confirm === "manual" ? "Request booking" : "Confirm booking";
  if (questions) return <QuestionRenderer set={questions} answers={answers} onChange={setAnswers} onSubmit={(checked) => submit(checked)} theme="public" audience="public" errors={errors}
    submitting={sending} submitLabel={label} header={fields} timeZone={tz} />;
  return <form className="ui-questions page" data-theme="public" noValidate onSubmit={(event: FormEvent) => { event.preventDefault(); void submit({}); }}>
    {fields}
    <div className="ui-q-actions"><button type="submit" className="ui-q-submit" disabled={sending}>{sending ? "Booking…" : label}</button></div>
  </form>;
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return <label className="bk-pub-field"><span>{label}</span>{children}{hint && !error && <small>{hint}</small>}{error && <small className="bk-pub-error" role="alert">{error}</small>}</label>;
}

function Verify({ base, id, onDone }: { base: string; id: string; onDone: (result: Confirmation) => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  return <form className="bk-pub-fields" noValidate onSubmit={(event) => { event.preventDefault(); call<Confirmation>(`${base}/verify`, { method: "POST", body: JSON.stringify({ id, code: code.trim() }) }).then(onDone, (reason: unknown) => setError(reason instanceof Error ? reason.message : "That code did not work")); }}>
    <h2 className="bk-pub-h2">Check your email</h2>
    <p className="ui-public-text">We sent a 6-digit code to confirm your address. Enter it to finish booking.</p>
    <Field label="Code" error={error ?? undefined}><input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value)} autoFocus /></Field>
    <div className="ui-q-actions"><button type="submit" className="ui-q-submit">Confirm</button></div>
  </form>;
}

function Confirmed({ done, mail, onAnother }: { done: Confirmation; mail: boolean; onAnother: () => void }) {
  const token = done.manageUrl.split("/").pop() ?? "";
  // Restored from history after mail was sent: the links are in that email, not kept in the tab's history (D1762).
  const linked = Boolean(done.manageUrl);
  const pending = done.status === "pending";
  return <PublicDone title={pending ? "Request sent" : "You're booked"}>
    <div className="bk-pub-done">
      <p><strong>{done.booking.typeTitle}</strong> with {done.booking.hostName}</p>
      {/* Formatted here like the form (the visitor's locale and clock, the zone they chose); mail keeps the server's text. */}
      <p>{publicWhenOr(done.booking.when, done.booking.start, done.booking.end, done.booking.tz)}</p>
      {done.booking.location && <p>{done.booking.location}</p>}
      {pending && <p>The host will confirm it. You'll get an email when they do.</p>}
      <p>{done.mailQueued ? "A confirmation is on its way to your inbox." : mail ? "We could not email you this time; keep this page's link." : "No email will be sent: save the link below to change or cancel."}</p>
      {linked ? <div className="bk-pub-actions">
        {/* A request is added to a calendar once the host confirms it (D1122). */}
        {!pending && <a className="bk-pub-button" href={`/api/public/bookings/manage/${encodeURIComponent(token)}/ics`} rel="noreferrer" download="booking.ics"><CalendarPlus aria-hidden="true" />Add to calendar</a>}
        <a className="bk-pub-link" href={done.manageUrl} rel="noreferrer">Reschedule or cancel</a>
      </div> : <p>Use the links in that email to add it to your calendar, reschedule or cancel.</p>}
      <div className="bk-pub-actions bk-pub-another"><button type="button" className="bk-pub-button secondary" onClick={onAnother}>Book another time</button></div>
    </div>
  </PublicDone>;
}

function ManagePage({ token }: { token: string }) {
  const { data, error } = useLoad(() => call<ManageView>(`/bookings/manage/${encodeURIComponent(token)}`), token);
  const [view, setView] = useState<ManageView | null>(null);
  const [mode, setMode] = useState<"view" | "reschedule" | "cancel">("view");
  const [tz, setTz] = useState(viewerZone);
  const [reason, setReason] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const current = view ?? data;
  const nonce = useMemo(() => current?.meta.renderNonce, [current]);
  if (error) return <PublicNotFound appName={appName()} />;
  if (!current) return <Loading />;
  const booking = current.booking;
  const Icon = LOCATION_ICONS[booking.locationKind];
  const act = async (action: "cancel" | "reschedule") => {
    setFailure(null);
    try {
      const result = await call<ManageView>(`/bookings/manage/${encodeURIComponent(token)}/${action}`, { method: "POST", body: JSON.stringify({ reason: reason || undefined, start: action === "reschedule" ? picked : undefined, nonce, website: "" }) });
      if (result.manageUrl) { window.history.replaceState(null, "", result.manageUrl); window.location.reload(); return; }
      setView(result);
      setMode("view");
    } catch (reasonError) {
      // The refused change spent the nonce: the page's current state brings a fresh one for the next try (D1121).
      if (renewsNonce(reasonError)) void call<ManageView>(`/bookings/manage/${encodeURIComponent(token)}`).then(setView, () => undefined);
      setFailure(reasonError instanceof PublicError && reasonError.code === "SLOT_TAKEN" ? "That time is no longer free. Choose another." : reasonError instanceof Error ? reasonError.message : "Could not change the booking");
    }
  };
  const cancelled = ["cancelled", "declined", "expired"].includes(booking.status);
  return <Shell meta={current.meta} accent={current.color}>
    <div className="bk-pub-manage">
      <p className="bk-pub-hostname">{booking.hostName}</p>
      <h1 className="ui-public-title">{booking.typeTitle}</h1>
      <p className={`bk-pub-status ${booking.status}`}>{cancelled ? "Cancelled" : booking.status === "pending" ? "Awaiting the host's confirmation" : booking.status === "confirmed" ? "Confirmed" : booking.status === "completed" ? "Completed" : booking.status}</p>
      <ul className="bk-pub-facts">
        <li><Clock aria-hidden="true" />{publicWhenOr(booking.when, booking.start, booking.end, tz)}</li>
        <li><Icon aria-hidden="true" />{booking.location || booking.locationLabel}</li>
        <li><Users aria-hidden="true" />{[booking.bookerName, ...booking.guests].join(", ")}</li>
      </ul>
      {booking.cancelReason && cancelled && <p className="ui-public-text">Reason: {booking.cancelReason}</p>}
      {mode === "view" && !cancelled && <div className="bk-pub-actions">
        {(booking.status === "confirmed" || booking.status === "completed") && <a className="bk-pub-button secondary" href={`/api/public/bookings/manage/${encodeURIComponent(token)}/ics`} rel="noreferrer" download="booking.ics"><CalendarPlus aria-hidden="true" />Add to calendar</a>}
        {current.canReschedule && <button type="button" className="bk-pub-button secondary" onClick={() => setMode("reschedule")}>Reschedule</button>}
        {current.canCancel && <button type="button" className="bk-pub-button danger" onClick={() => setMode("cancel")}>Cancel booking</button>}
      </div>}
      {mode === "reschedule" && <section className="bk-pub-reschedule" aria-label="Choose a new time">
        <SlotPicker load={(from, to, zone) => call<SlotDays>(`/bookings/manage/${encodeURIComponent(token)}/slots?${new URLSearchParams({ from, to, tz: zone })}`)} tz={tz} onTz={setTz} picked={picked} onPick={setPicked} label="Choose a new time" duration={booking.durationMin} />
        <Field label="Message to the host (optional)"><textarea maxLength={500} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        <div className="bk-pub-actions">
          <button type="button" className="bk-pub-button" disabled={!picked} onClick={() => void act("reschedule")}>{picked ? moveToLabel(picked, booking.durationMin, tz, (iso) => new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso))) : "Pick a new time"}</button>
          <button type="button" className="bk-pub-link" onClick={() => setMode("view")}>Keep the current time</button>
        </div>
      </section>}
      {mode === "cancel" && <form className="bk-pub-fields" noValidate onSubmit={(event) => { event.preventDefault(); void act("cancel"); }}>
        <Field label="Reason (optional)"><textarea maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} autoFocus /></Field>
        <div className="bk-pub-actions">
          <button type="submit" className="bk-pub-button danger">Cancel booking</button>
          <button type="button" className="bk-pub-link" onClick={() => setMode("view")}>Keep it</button>
        </div>
      </form>}
      {failure && <p className="bk-pub-error" role="alert">{failure}</p>}
    </div>
  </Shell>;
}
