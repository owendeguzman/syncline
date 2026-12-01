import type { Incident } from "../../worker/lib/types";

/** Shown on every page while a chaos scenario runs, so nobody mistakes the failures for a real problem. */
export function IncidentBanner({ incident, now }: { incident: Incident; now: number }) {
  const secondsLeft = Math.max(0, Math.ceil(((incident.faultUntil ?? now) - now) / 1000));
  return (
    <a className="incident-banner" href="#/chaos">
      <span className="marker marker-bad" aria-hidden="true" />
      <strong>{incident.title}</strong>
      <span>
        {incident.status === "fault"
          ? `fault active, ${secondsLeft} s left`
          : `recovering: ${incident.progress.delivered} of ${incident.affected} back`}
      </span>
      <span className="banner-link">View incident →</span>
    </a>
  );
}
