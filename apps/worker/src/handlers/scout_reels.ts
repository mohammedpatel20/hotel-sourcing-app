import { join } from "node:path";
import { BUCKETS, storagePath } from "@hsa/shared/rules";
import type { ReelRow, ScoutReel } from "@hsa/shared/schemas";
import { FatalError, type JobHandler } from "@hsa/shared/jobs";
import { runScout } from "../agents/scout";
import { allocate } from "../quota";
import { check, download, enqueue, getHotel, llmCtx, updateHotel, upload, withTmp } from "./common";

/**
 * Scout covers (one grid per 30 reels), store scout fields, run quota, set coverage/verdict/status,
 * mark picks + pick_rank, enqueue download_reel (or inspect_and_cut if the raw file already exists) per pick.
 * Reels already scouted (scouted_at set) are not sent to the model again (retry-safe, no double cost).
 */
export const handleScoutReels: JobHandler<"scout_reels"> = async (job, ctx) => {
  const db = ctx.supabase;
  const hotel = await getHotel(db, job.payload.hotelId);
  if (!hotel.ig_handle || !hotel.ig_account_type) throw new FatalError(`hotel ${hotel.portal_id} has no IG account`);
  const reels = check(
    await db.from("reels").select("*").eq("hotel_id", hotel.id).eq("discarded", false).order("created_at", { ascending: true }),
    "load reels",
  ) as ReelRow[];

  const current = { id: hotel.id, status: hotel.status };
  if (hotel.status !== "scouting") {
    await updateHotel(db, ctx, current, { status: "scouting" });
    current.status = "scouting";
  }

  const todo = reels.filter((r) => !r.scouted_at);
  const results = new Map<string, ScoutReel>();
  for (const r of reels) {
    if (r.scouted_at) results.set(r.id, { code: r.ig_code, category: r.scout_category, rejectReasons: r.scout_rejects as ScoutReel["rejectReasons"], score: r.scout_score ?? 0 });
  }

  if (todo.length > 0) {
    await withTmp(async (dir) => {
      const inputs = await Promise.all(
        todo.map(async (r) => {
          let coverPath: string | null = null;
          if (r.cover_path) {
            coverPath = await download(db, BUCKETS.frames, r.cover_path, join(dir, `${r.ig_code}.jpg`)).catch((err: unknown) => {
              ctx.log.warn({ err, reelId: r.id }, "cover download failed; blank tile");
              return null;
            });
          }
          return { code: r.ig_code, caption: r.caption, durationS: r.duration_s, coverPath };
        }),
      );
      const out = await runScout(
        { hotelName: hotel.name, city: hotel.city, handle: hotel.ig_handle!, accountType: hotel.ig_account_type!, reels: inputs },
        llmCtx(job, ctx),
      );
      await Promise.all(out.grids.map((g, i) => upload(db, BUCKETS.frames, storagePath.grid(hotel.portal_id, `scout_${i + 1}`), g, "image/jpeg")));
      const now = new Date().toISOString();
      for (const [k, r] of todo.entries()) {
        const s = out.reels[k]!;
        results.set(r.id, s);
        check(
          await db
            .from("reels")
            .update({ scout_category: s.category, scout_rejects: s.rejectReasons, scout_score: s.score, scouted_at: now })
            .eq("id", r.id),
          "update reel scout fields",
        );
      }
    });
  }

  const alloc = allocate(reels.map((r) => {
    const s = results.get(r.id)!;
    return { id: r.id, category: s.category, rejects: s.rejectReasons, score: s.score };
  }));
  for (const rr of alloc.ranked) {
    check(await db.from("reels").update({ pick_rank: rr.pickRank, picked: rr.picked }).eq("id", rr.id), "update reel pick");
  }
  ctx.log.info({ verdict: alloc.verdict, coverage: alloc.coverage, usable: alloc.usable, picks: alloc.picks.length, perCategory: alloc.perCategory }, "quota allocated");

  if (alloc.verdict === "skip") {
    await updateHotel(db, ctx, current, { coverage: alloc.coverage, verdict: "skip", status: "skipped" });
    return;
  }
  await updateHotel(db, ctx, current, { coverage: alloc.coverage, verdict: "go", status: "sourcing" });
  const byId = new Map(reels.map((r) => [r.id, r]));
  for (const p of alloc.picks) {
    const reel = byId.get(p.id)!;
    const base = { hotelId: hotel.id, reelId: reel.id, category: p.category, slot: p.slot!, version: 1 };
    if (reel.raw_path) await enqueue(db, { type: "inspect_and_cut", payload: base });
    else await enqueue(db, { type: "download_reel", payload: { ...base, igCode: reel.ig_code } });
  }
};
