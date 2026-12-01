import type { Rule } from "../../worker/lib/rules";
import type { HubSnapshot, ScenarioKind } from "../../worker/lib/types";

/**
 * Every call the browser makes to the Worker, in one place.
 * Why a plain object of functions instead of a client library: there are nine endpoints and they all
 * return JSON. One `post` helper turns a non-2xx response into an Error with the server's message,
 * so callers only handle the happy path and useActions shows the error.
 */

export type SimulateKind = "duplicate" | "bad-signature";

export interface SimulateResult {
  status: number;
  body: { result?: string; error?: string };
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  async state(): Promise<HubSnapshot> {
    const res = await fetch("/api/state");
    if (!res.ok) throw new Error(`Couldn't load state (${res.status})`);
    return res.json();
  },
  simulate: (kind: SimulateKind, replayId?: string) => post<SimulateResult>("/api/simulate", { kind, replayId }),
  poll: () => post<{ result: string }>("/api/poll"),
  setRules: (rules: Rule[]) => post<{ ok: boolean; rules: Rule[] }>("/api/rules", { rules }),
  resetRules: () => post<{ ok: boolean }>("/api/rules/reset"),
  runScenario: (kind: ScenarioKind) => post<{ ok: boolean }>("/api/scenarios", { kind }),
  retry: (id: string) => post<{ ok: boolean }>(`/api/events/${encodeURIComponent(id)}/retry`),
  setFailureRate: (failureRate: number) => post<{ ok: boolean }>("/api/settings", { failureRate }),
  reset: () => post<{ ok: boolean }>("/api/reset"),
};
