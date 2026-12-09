import { noteResponseBuild } from "./update/buildWatch";

let csrfToken = "";

export function setCsrfToken(token: string) {
  csrfToken = token;
}

export function getCsrfToken() {
  return csrfToken;
}

export class ApiError extends Error {
  /** `retryAfter`: the response's Retry-After in seconds, when it sent one (a 429). */
  constructor(message: string, public status: number, public payload?: unknown, public retryAfter?: number) {
    super(message);
  }
}

/**
 * Wave 23 QA F1: whether the last request failed at the network (or with a 5xx), and who wants to
 * know when a request succeeds again. Some browsers never fire `online` (phone emulation, some real
 * phones); the first successful response after a failure is the next best sign the network is back.
 */
let lastRequestFailed = false;
const recoveredListeners = new Set<() => void>();
export function onApiRecovered(listener: () => void) {
  recoveredListeners.add(listener);
  return () => { recoveredListeners.delete(listener); };
}
/** Records one request's outcome; after a failure, the first success tells the listeners. Exported for tests. */
export function noteRequestOutcome(ok: boolean) {
  if (!ok) { lastRequestFailed = true; return; }
  if (!lastRequestFailed) return;
  lastRequestFailed = false;
  for (const listener of [...recoveredListeners]) {
    try { listener(); } catch { /* a listener's failure is its own */ }
  }
}

/**
 * The request api() sends (D1180). The server refuses every mutation without a JSON Content-Type
 * (server/auth.ts requireMutationSafety), so a non-GET with no body is sent as `{}` with the
 * header; a bodyless DELETE or POST ("start a round", "move to Bin") would otherwise answer 415.
 * Exported for tests.
 */
export function apiRequestInit(options: RequestInit = {}): RequestInit {
  const method = (options.method ?? "GET").toUpperCase();
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  const headers = new Headers(options.headers);
  let body = options.body;
  if (mutation && (body === undefined || body === null || body === "")) body = "{}";
  if (body) headers.set("Content-Type", "application/json");
  if (csrfToken && mutation) headers.set("X-CSRF-Token", csrfToken);
  const init: RequestInit = { ...options, ...(body ? { body } : {}), headers, credentials: "same-origin" };
  // D1719: browsers refuse a keepalive request whose body (with the others in flight) passes 64 KiB.
  if (init.keepalive && !keepaliveFits(init.body)) delete init.keepalive;
  return init;
}

/** The largest body sent with `keepalive` (D1719): under the browsers' 64 KiB total, leaving room for others. */
export const KEEPALIVE_BODY_LIMIT = 60 * 1024;
function keepaliveFits(body: RequestInit["body"]) {
  if (body === undefined || body === null) return true;
  return typeof body === "string" && new TextEncoder().encode(body).length <= KEEPALIVE_BODY_LIMIT;
}

/**
 * `keepalive: true` (D1719, the draft save sent as the page is left) lets the request outlive the
 * page when its body fits (KEEPALIVE_BODY_LIMIT); a larger body, or one the browser refuses with a
 * TypeError (the 64 KiB is shared with other keepalive requests), is sent as an ordinary request.
 */
export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  let response: Response;
  const init = apiRequestInit(options);
  try {
    try {
      response = await fetch(`/api${path}`, init);
    } catch (error) {
      if (!init.keepalive || !(error instanceof TypeError)) throw error;
      response = await fetch(`/api${path}`, { ...init, keepalive: false });
    }
  } catch (error) {
    noteRequestOutcome(false);
    throw error;
  }
  noteRequestOutcome(response.status < 500);
  // Update notice: the build the server serves (X-Nook-Build) costs nothing to read here.
  noteResponseBuild(response);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = typeof payload?.error === "string" ? payload.error : `Request failed (${response.status})`;
    const retryAfter = Number(response.headers?.get("Retry-After") ?? NaN);
    throw new ApiError(message, response.status, payload, Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined);
  }
  return payload as T;
}
