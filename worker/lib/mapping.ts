import type { CrmEvent, TaskPayload } from "./types";

/**
 * Decide what task (if any) a CRM event turns into.
 * Returning null means "we don't sync this event type"; the event is recorded as skipped.
 */
export function mapEventToTask(event: CrmEvent): TaskPayload | null {
  const { company, contact, amountDkk } = event.data;
  switch (event.type) {
    case "deal.won": {
      const big = (amountDkk ?? 0) >= 100_000;
      return {
        title: `Kick off onboarding for ${company}`,
        description: `Deal won${amountDkk ? ` (${formatDkk(amountDkk)})` : ""}. Book the kickoff with ${contact}.`,
        dueInDays: big ? 1 : 3,
        priority: big ? "high" : "normal",
      };
    }
    case "contact.created":
      return {
        title: `Intro call with ${contact}`,
        description: `New contact at ${company}. Reach out within two working days.`,
        dueInDays: 2,
        priority: "normal",
      };
    case "deal.lost":
      return null;
  }
}

function formatDkk(amount: number): string {
  return `${new Intl.NumberFormat("da-DK").format(amount)} DKK`;
}

/** Basic shape check for incoming JSON. We never trust webhook bodies. */
export function parseCrmEvent(value: unknown): CrmEvent | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const data = v.data as Record<string, unknown> | undefined;
  const types = ["deal.won", "deal.lost", "contact.created"];
  if (
    typeof v.id !== "string" || v.id.length === 0 || v.id.length > 100 ||
    typeof v.type !== "string" || !types.includes(v.type) ||
    typeof v.occurredAt !== "string" ||
    typeof data !== "object" || data === null ||
    typeof data.company !== "string" || typeof data.contact !== "string" ||
    (data.amountDkk !== undefined && typeof data.amountDkk !== "number")
  ) {
    return null;
  }
  return {
    id: v.id,
    type: v.type as CrmEvent["type"],
    occurredAt: v.occurredAt,
    data: {
      company: data.company.slice(0, 120),
      contact: data.contact.slice(0, 120),
      ...(typeof data.amountDkk === "number" ? { amountDkk: data.amountDkk } : {}),
    },
  };
}
