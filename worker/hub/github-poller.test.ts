import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchNewEvents } from "./github-poller";

afterEach(() => vi.restoreAllMocks());

describe("fetchNewEvents", () => {
  it("shows a fixed message when GitHub can't be reached and logs the detail", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.7:443 internal-host"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await fetchNewEvents(new Date(0), undefined, 1_000);
    expect(outcome).toMatchObject({ ok: false, message: "Couldn't reach GitHub" });
    expect(log).toHaveBeenCalled();
  });
});
