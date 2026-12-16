import { describe, expect, it } from "vitest";
import { allocate, type ScoutedReel } from "../src/pipeline/quota";

const r = (id: string, category: ScoutedReel["category"], score = 0.5, rejects: string[] = []): ScoutedReel => ({ id, category, rejects, score });

describe("allocate (quota)", () => {
  it("caps each category at its quota, ranks clean > score > input order, keeps backups", () => {
    const reels = [
      r("v1", "Views", 0.4), r("v2", "Views", 0.9), r("v3", "Views", 0.9, ["text"]), r("v4", "Views", 0.7), r("v5", "Views", 0.4),
      r("u1", "Unique"), r("rm1", "Rooms"), r("f1", "FnB"), r("x", null, 0.1, ["dark"]),
    ];
    const a = allocate(reels);
    expect(a.verdict).toBe("go");
    expect(a.usable).toBe(8);
    const views = a.ranked.filter((x) => x.category === "Views");
    expect(views.map((x) => x.id)).toEqual(["v2", "v4", "v1", "v5", "v3"]);
    expect(views.filter((x) => x.picked).map((x) => [x.id, x.slot])).toEqual([["v2", 1], ["v4", 2], ["v1", 3]]);
    expect(a.perCategory.Views).toEqual({ usable: 5, picked: 3, quota: 3 });
    expect(a.coverage).toBe(0.6); // 3 + 1 + 1 + 1 of 10
    expect(a.picks.map((p) => p.category)).toEqual(["Views", "Views", "Views", "Unique", "Rooms", "FnB"]);
  });

  it("go with a single usable reel; skip with none", () => {
    const one = allocate([r("a", "Views"), r("e", null)]);
    expect(one.verdict).toBe("go");
    expect(one.picks.map((x) => x.id)).toEqual(["a"]);
    const none = allocate([r("e", null, 0.1, ["dark"])]);
    expect(none.verdict).toBe("skip");
    expect(none.picks).toEqual([]);
    expect(none.coverage).toBe(0);
  });
});
