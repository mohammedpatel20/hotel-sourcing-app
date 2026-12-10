import { describe, expect, it } from "vitest";
import { aggregate, formatReport, type HotelRow, type LlmEvent } from "../cost-report-core";

const ev = (hotel: string | null, user: string | null, agent: string, cost: number | string, replay = false): LlmEvent => ({
  hotel_id: hotel, user_id: user, created_at: "2026-12-10T10:00:00Z",
  data: { agent, model: agent === "scout" ? "claude-haiku-5-5" : "claude-sonnet-5-5", costUsd: cost, replay, inputTokens: 100, outputTokens: 10 },
});
const hotels: HotelRow[] = [
  { id: "h1", portal_id: "P1", name: "Alpha", status: "exported", owner_id: "u1" },
  { id: "h2", portal_id: "P2", name: "Beta", status: "exported", owner_id: "u2" },
  { id: "h3", portal_id: "P3", name: "Gamma", status: "exported", owner_id: "u2" }, // exported, no LLM calls
  { id: "h4", portal_id: "P4", name: "Delta", status: "reviewing", owner_id: "u1" },
];
const profiles = [{ user_id: "u1", display_name: "Mo" }, { user_id: "u2", display_name: null }];
const events = [
  ev("h1", "u1", "finder", 0.1), ev("h1", "u1", "inspector", "0.25"), ev("h1", "u1", "inspector", 0.2), // 0.55 -> over
  ev("h2", "u2", "scout", 0.05), ev("h2", "u2", "inspector", 0, true),
  ev("h4", "u1", "reviser", 0.3),
  ev(null, "u2", "finder", 0.01),
  ev("gone", null, "inspector", 0.02), // deleted hotel, no user
];

describe("cost-report aggregate", () => {
  const r = aggregate(events, hotels, profiles);

  it("totals, live vs replay, tokens", () => {
    expect(r.total.calls).toBe(8);
    expect(r.total.liveCalls).toBe(7);
    expect(r.total.costUsd).toBeCloseTo(0.93, 10);
    expect(r.total.inputTokens).toBe(800);
    expect(r.unattributed).toMatchObject({ calls: 1, costUsd: 0.01 });
  });

  it("per hotel, sorted desc, flags over the threshold (strictly greater)", () => {
    expect(r.hotels.map((h) => h.portalId)).toEqual(["P1", "P4", "P2", "?", "P3"]);
    expect(r.hotels[0]).toMatchObject({ name: "Alpha", owner: "Mo", calls: 3, over: true });
    expect(r.hotels[0]!.costUsd).toBeCloseTo(0.55, 10);
    expect(r.overThreshold.map((h) => h.portalId)).toEqual(["P1"]);
    expect(r.hotels.find((h) => h.hotelId === "gone")).toMatchObject({ name: "(deleted hotel)", status: "?" });
    expect(aggregate(events, hotels, profiles, 0.55).overThreshold).toEqual([]);
  });

  it("avg per exported hotel includes exported hotels without LLM calls", () => {
    expect(r.exported.hotels).toBe(3);
    expect(r.exported.costUsd).toBeCloseTo(0.6, 10);
    expect(r.exported.avgUsd).toBeCloseTo(0.2, 10);
    expect(aggregate([], [], []).exported.avgUsd).toBeNull();
  });

  it("per user (display name, id prefix fallback, (none)) and per agent", () => {
    expect(r.users.map((u) => [u.name, Number(u.costUsd.toFixed(4))])).toEqual([["Mo", 0.85], ["u2", 0.06], ["(none)", 0.02]]);
    const insp = r.agents.find((a) => a.agent === "inspector")!;
    expect(insp).toMatchObject({ calls: 4, liveCalls: 3 });
    expect(insp.costUsd).toBeCloseTo(0.47, 10);
    expect(r.agents[0]!.agent).toBe("inspector");
    expect(r.models.map((m) => m.model)).toEqual(["claude-sonnet-5-5", "claude-haiku-5-5"]);
  });

  it("tolerates junk cost values and missing data", () => {
    const x = aggregate([{ hotel_id: "h1", user_id: "u1", created_at: "", data: null }, ev("h1", "u1", "finder", "abc")], hotels, profiles);
    expect(x.total).toMatchObject({ calls: 2, costUsd: 0 });
    expect(x.agents.map((a) => a.agent).sort()).toEqual(["(unknown)", "finder"]);
  });

  it("text output names flagged hotels", () => {
    const txt = formatReport(r, { source: "local" });
    expect(txt).toContain("OVER $0.5000 PER HOTEL (1)");
    expect(txt).toContain("!! P1 Alpha");
    expect(txt).toContain("avg per exported hotel $0.2000");
    expect(formatReport(aggregate([], hotels, profiles))).toContain("No hotel over $0.5000.");
  });
});
