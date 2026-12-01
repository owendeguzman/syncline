import { describe, expect, it } from "vitest";
import { mapEventToTask, parseCrmEvent } from "./mapping";
import type { CrmEvent } from "./types";

const base: CrmEvent = {
  id: "evt_1",
  type: "deal.won",
  occurredAt: "2026-12-01T10:00:00Z",
  data: { company: "Fjord Freight", contact: "Sara Lind", amountDkk: 150_000 },
};

describe("mapping CRM events to tasks", () => {
  it("turns a big won deal into a high-priority onboarding task due tomorrow", () => {
    const task = mapEventToTask(base);
    expect(task).toMatchObject({ title: "Kick off onboarding for Fjord Freight", priority: "high", dueInDays: 1 });
  });

  it("gives small deals normal priority", () => {
    expect(mapEventToTask({ ...base, data: { ...base.data, amountDkk: 30_000 } })?.priority).toBe("normal");
  });

  it("creates an intro call for new contacts", () => {
    expect(mapEventToTask({ ...base, type: "contact.created" })?.title).toBe("Intro call with Sara Lind");
  });

  it("skips lost deals", () => {
    expect(mapEventToTask({ ...base, type: "deal.lost" })).toBeNull();
  });
});

describe("parsing webhook bodies", () => {
  it("accepts a valid event", () => {
    expect(parseCrmEvent(base)).toEqual(base);
  });

  it("rejects unknown types and missing fields", () => {
    expect(parseCrmEvent({ ...base, type: "deal.deleted" })).toBeNull();
    expect(parseCrmEvent({ ...base, data: { company: "X" } })).toBeNull();
    expect(parseCrmEvent(null)).toBeNull();
    expect(parseCrmEvent("evt")).toBeNull();
  });

  it("drops unexpected fields", () => {
    const parsed = parseCrmEvent({ ...base, data: { ...base.data, admin: true } });
    expect(parsed?.data).not.toHaveProperty("admin");
  });
});
