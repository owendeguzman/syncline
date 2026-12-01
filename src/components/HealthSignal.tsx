import type { Health } from "../../worker/lib/types";

const HEALTH_TEXT: Record<Health, string> = {
  healthy: "All tasks syncing",
  degraded: "Syncing, with retries",
  failing: "Events need attention",
};

/** Pipeline health as an indicator lamp plus a label. Colour is never the only signal. */
export function HealthSignal({ health }: { health: Health | undefined }) {
  return (
    <p className={`health-pill health-${health ?? "healthy"}`} role="status">
      <span className="dot" aria-hidden="true" />
      {health ? HEALTH_TEXT[health] : "Connecting…"}
    </p>
  );
}
