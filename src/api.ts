import type { HubSnapshot } from "../worker/lib/types";

export type SimulateKind = "deal.won" | "deal.lost" | "contact.created" | "duplicate" | "bad-signature" | "burst";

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
  retry: (id: string) => post<{ ok: boolean }>(`/api/events/${encodeURIComponent(id)}/retry`),
  setFailureRate: (failureRate: number) => post<{ ok: boolean }>("/api/settings", { failureRate }),
  reset: () => post<{ ok: boolean }>("/api/reset"),
};
