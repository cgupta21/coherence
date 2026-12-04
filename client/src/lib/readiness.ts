import { API_URL } from "./config";

export type ReadinessState = "ready" | "offline" | "unavailable" | "timeout" | "network-error";
export interface Readiness { state: ReadinessState; }
export const readinessUrl = (base = API_URL) => `${base.replace(/\/$/, "")}/api/health`;
let flight: Promise<Readiness> | null = null;
let previous: { result: Readiness; at: number } | null = null;

/** One bounded read; callers explicitly retry. No background polling or credentials. */
export function warmServer(options: { force?: boolean; timeoutMs?: number } = {}): Promise<Readiness> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve({ state: "offline" });
  if (flight) return flight;
  if (!options.force && previous && Date.now() - previous.at < 30_000) return Promise.resolve(previous.result);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
  flight = (async (): Promise<Readiness> => {
    try {
      const response = await fetch(readinessUrl(), { method: "GET", credentials: "omit", cache: "no-store", signal: controller.signal });
      return { state: response.ok && await response.text() === "ok" ? "ready" : "unavailable" };
    } catch { return { state: controller.signal.aborted ? "timeout" : "network-error" }; }
    finally { clearTimeout(timer); }
  })().then(result => { previous = { result, at: Date.now() }; return result; }).finally(() => { flight = null; });
  return flight;
}

export const readinessMessage = (state: ReadinessState | "checking") => ({
  checking: "Getting things ready…",
  ready: "",
  offline: "You’re offline. Connect to sign in. Previously opened drafts remain on this device for their account.",
  unavailable: "Unable to connect. Please try again.",
  timeout: "Unable to connect. Please try again.",
  "network-error": "Unable to connect. Please try again.",
})[state];
