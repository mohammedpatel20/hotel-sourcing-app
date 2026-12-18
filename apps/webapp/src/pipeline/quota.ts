import { CATEGORIES, GO_THRESHOLD, TOTAL_QUOTA, type CategorySlug } from "@hsa/shared/rules";
// Port of apps/worker/src/quota.ts (unchanged logic).

// Pure quota allocator (no LLM, no IO). Rules: CONTEXT.md / rules.ts.
// usable reel = Scout gave it a category (rejects on a categorised reel mean "fixable by a straight cut"; ranked lower).
// Within a category: clean reels first, then score desc, then input order (stable).
// Every usable reel gets pick_rank 1..n within its category; rank <= quota is picked and its slot = rank.
// Remaining ranks are backups that replace_clip_reel takes in pick_rank order. No redistribution across categories.

export interface ScoutedReel {
  id: string;
  category: CategorySlug | null;
  rejects: readonly string[];
  score: number | null;
}

export interface RankedReel {
  id: string;
  category: CategorySlug;
  pickRank: number;
  picked: boolean;
  /** slot number (1..quota) when picked */
  slot: number | null;
}

export interface Allocation {
  verdict: "go" | "skip";
  /** filled slots (each category capped at its quota) / TOTAL_QUOTA, 0..1 rounded to 2 decimals */
  coverage: number;
  usable: number;
  /** picked reels in category priority order, then slot */
  picks: RankedReel[];
  /** every usable reel (picked + backups) */
  ranked: RankedReel[];
  perCategory: Record<CategorySlug, { usable: number; picked: number; quota: number }>;
}

export function allocate(reels: readonly ScoutedReel[]): Allocation {
  const indexed = reels.map((r, i) => ({ r, i }));
  const perCategory = {} as Allocation["perCategory"];
  const ranked: RankedReel[] = [];
  let filled = 0;
  let usable = 0;

  for (const cat of CATEGORIES) {
    const inCat = indexed
      .filter(({ r }) => r.category === cat.slug)
      .sort(
        (a, b) =>
          Number(a.r.rejects.length > 0) - Number(b.r.rejects.length > 0) ||
          (b.r.score ?? 0) - (a.r.score ?? 0) ||
          a.i - b.i,
      );
    usable += inCat.length;
    const n = Math.min(inCat.length, cat.quota);
    filled += n;
    perCategory[cat.slug] = { usable: inCat.length, picked: n, quota: cat.quota };
    inCat.forEach(({ r }, k) => {
      const pickRank = k + 1;
      ranked.push({ id: r.id, category: cat.slug, pickRank, picked: pickRank <= cat.quota, slot: pickRank <= cat.quota ? pickRank : null });
    });
  }

  const verdict = usable >= GO_THRESHOLD ? "go" : "skip";
  if (verdict === "skip") {
    for (const r of ranked) {
      r.picked = false;
      r.slot = null;
    }
    for (const c of Object.values(perCategory)) c.picked = 0;
  }
  return {
    verdict,
    coverage: Math.round((filled / TOTAL_QUOTA) * 100) / 100,
    usable,
    picks: ranked.filter((r) => r.picked),
    ranked,
    perCategory,
  };
}
