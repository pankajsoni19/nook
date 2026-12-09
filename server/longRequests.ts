/**
 * Long-lived requests and Bun's idle timeout (Wave 43 fixes, QA D1).
 *
 * Bun closes a connection that has neither sent nor received a byte for `idleTimeout` seconds
 * (10 s unless the server says otherwise), and that includes a handler still waiting to answer.
 * Normal requests keep that limit (`SERVER_IDLE_TIMEOUT_SECONDS`, set explicitly in server/index.ts).
 * The requests that are meant to stay open lift it for themselves with `keepRequestOpen`:
 * - the SSE streams: GET /api/chats/:id/updates, GET /api/runs/:id/events, and a streamed
 *   POST /api/v1/agents/:id/runs;
 * - the calls that wait for an agent run's answer: a plain POST /api/v1/agents/:id/runs, and
 *   run_agent over MCP or POST /api/v1/tools/run_agent.
 * The SSE streams also write a `: ping` comment every `SSE_TIMING.pingMs` (well under any proxy's
 * idle limit), and the shared-chat stream re-checks access every `SSE_TIMING.accessCheckMs`,
 * independently of the pings.
 *
 * A request that waits for a search executor (server/searchPool.ts) may stay silent for the queue
 * wait plus the search deadline: `allowRequestIdle` raises its limit to that (never lowers it, never
 * touches a request kept open). It finds the request through `serveRequest`, which server/index.ts
 * wraps every request in, so every route that searches gets it without naming itself here.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export const SERVER_IDLE_TIMEOUT_SECONDS = 10;

export const SSE_TIMING = { pingMs: 5_000, accessCheckMs: 15_000 };

/** Tests only: change the ping and access-check intervals; returns a function that restores them. */
export function setSseTimingForTests(patch: Partial<typeof SSE_TIMING>) {
  const before = { ...SSE_TIMING };
  Object.assign(SSE_TIMING, patch);
  return () => { Object.assign(SSE_TIMING, before); };
}

type IdleServer = { timeout(request: Request, seconds: number): void };
let bunServer: IdleServer | null = null;

/** The request being served (the original one Bun passed in), its server, and the idle limit it has now. */
type Served = { request: Request; server: IdleServer | null; seconds: number };
const servedStore = new AsyncLocalStorage<Served>();

/** server/index.ts's fetch hands Bun's server here on every request (the second argument of fetch). */
export function noteServer(server: unknown) {
  if (server && typeof (server as IdleServer).timeout === "function") bunServer = server as IdleServer;
}

/**
 * Serves `request` with `handle` (server/index.ts's fetch): notes Bun's server and remembers the
 * request for `allowRequestIdle` in everything the handler runs.
 */
export function serveRequest<T>(request: Request, server: unknown, handle: () => T, idleSeconds = SERVER_IDLE_TIMEOUT_SECONDS): T {
  noteServer(server);
  const idle = server && typeof (server as IdleServer).timeout === "function" ? server as IdleServer : null;
  return servedStore.run({ request, server: idle, seconds: idleSeconds }, handle);
}

/** No idle timeout for this request (Bun's `server.timeout(request, 0)`). `request` must be the original one Bun passed in. */
export function keepRequestOpen(request: Request) {
  const served = servedStore.getStore();
  if (served?.request === request) served.seconds = 0;
  try {
    (served?.request === request ? served.server : bunServer)?.timeout(request, 0);
  } catch {
    // Not a request of this server (an in-process test calling app.fetch): nothing to lift.
  }
}

/**
 * The request being served may stay silent for `ms` from now (rounded up to whole seconds): its idle
 * limit becomes at least that. Nothing outside a request, nothing for a request kept open, never lower.
 * Each call starts the count again (Bun's `server.timeout` restarts the idle timer).
 */
export function allowRequestIdle(ms: number) {
  const served = servedStore.getStore();
  if (!served?.server || served.seconds === 0 || served.request.signal.aborted) return;
  const seconds = Math.min(255, Math.max(served.seconds, Math.ceil(ms / 1000)));
  try {
    served.server.timeout(served.request, seconds);
    served.seconds = seconds;
  } catch {
    // The request was already answered: nothing to keep open.
  }
}
