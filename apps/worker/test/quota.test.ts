import { describe, expect, it } from "vitest";
import type { CategorySlug } from "@hsa/shared/rules";
import { allocate, type ScoutedReel } from "../src/quota";

let n = 0;
const reel = (category: CategorySlug | null, score = 0.5, rejects: string[] = []): ScoutedReel => ({
  id: `r${++n}`,
  category,
  rejects: category === null && rejects.length === 0 ? ["generic"] : rejects,
  score,
});

describe("allocate", () => {
  it("full hotel: fills every quota, coverage 1, go", () => {
    const reels = [
      ...[0.9, 0.8, 0.7, 0.6].map((s) => reel("Views", s)),
      reel("Unique"), reel("Unique"), reel("Rooms"), reel("Rooms"),
      reel("FnB"), reel("Surroundings"), reel("Amenities"), reel(null),
    ];
    const a = allocate(reels);
    expect(a.verdict).toBe("go");
    expect(a.coverage).toBe(1);
    expect(a.usable).toBe(11);
    expect(a.picks).toHaveLength(10);
    expect(a.perCategory.Views).toEqual({ usable: 4, picked: 3, quota: 3 });
    // backup Views reel ranked 4, not picked
    const backup = a.ranked.find((r) => r.category === "Views" && r.pickRank === 4)!;
    expect(backup.picked).toBe(false);
    expect(backup.slot).toBeNull();
    expect(backup.id).toBe(reels[3]!.id);
  });

  it("ranks by score desc within category and assigns slots 1..quota", () => {
    const reels = [reel("Views", 0.2), reel("Views", 0.9), reel("Views", 0.5), reel("Rooms", 0.1), reel("FnB", 0.3)];
    const a = allocate(reels);
    const views = a.picks.filter((p) => p.category === "Views");
    expect(views.map((v) => v.id)).toEqual([reels[1]!.id, reels[2]!.id, reels[0]!.id]);
    expect(views.map((v) => v.slot)).toEqual([1, 2, 3]);
  });

  it("clean reels rank above reels with rejects even with lower score", () => {
    const flawed = reel("Rooms", 0.95, ["logo"]);
    const clean = reel("Rooms", 0.4);
    const third = reel("Rooms", 0.6);
    const a = allocate([flawed, clean, third, reel("Views"), reel("Views")]);
    const rooms = a.ranked.filter((r) => r.category === "Rooms");
    expect(rooms.map((r) => r.id)).toEqual([third.id, clean.id, flawed.id]);
    expect(rooms[2]!.picked).toBe(false);
  });

  it("ties keep input order", () => {
    const a1 = reel("Unique", 0.5);
    const a2 = reel("Unique", 0.5);
    const a3 = reel("Unique", 0.5);
    const a = allocate([a1, a2, a3, reel("Views"), reel("Views")]);
    expect(a.ranked.filter((r) => r.category === "Unique").map((r) => r.id)).toEqual([a1.id, a2.id, a3.id]);
  });

  it("verdict threshold: 5 usable = go, 4 usable = skip with no picks", () => {
    const five = [reel("Views"), reel("Views"), reel("Views"), reel("Views"), reel("Views")];
    const g = allocate(five);
    expect(g.verdict).toBe("go");
    expect(g.usable).toBe(5);
    expect(g.coverage).toBe(0.3); // Views capped at 3
    expect(g.picks).toHaveLength(3);

    const four = [reel("Views"), reel("Rooms"), reel("FnB"), reel("Amenities"), reel(null), reel(null)];
    const s = allocate(four);
    expect(s.verdict).toBe("skip");
    expect(s.usable).toBe(4);
    expect(s.picks).toHaveLength(0);
    expect(s.ranked.every((r) => !r.picked && r.slot === null)).toBe(true);
    expect(s.coverage).toBe(0.4);
  });

  it("no redistribution: missing categories leave slots unfilled", () => {
    const reels = Array.from({ length: 8 }, () => reel("Views"));
    const a = allocate(reels);
    expect(a.verdict).toBe("go");
    expect(a.picks).toHaveLength(3);
    expect(a.coverage).toBe(0.3);
    expect(a.ranked.filter((r) => !r.picked)).toHaveLength(5);
  });

  it("picks are ordered by category priority", () => {
    const a = allocate([reel("Amenities"), reel("FnB"), reel("Rooms"), reel("Unique"), reel("Views"), reel("Surroundings")]);
    expect(a.picks.map((p) => p.category)).toEqual(["Views", "Unique", "Rooms", "FnB", "Surroundings", "Amenities"]);
  });

  it("empty input", () => {
    const a = allocate([]);
    expect(a).toMatchObject({ verdict: "skip", coverage: 0, usable: 0, picks: [], ranked: [] });
  });

  it("null scores sort as 0", () => {
    const x = reel("FnB", 0.1);
    const y: ScoutedReel = { id: "ny", category: "FnB", rejects: [], score: null };
    const a = allocate([y, x]);
    expect(a.ranked[0]!.id).toBe(x.id);
  });
});
