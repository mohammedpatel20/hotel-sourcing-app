import type { BridgeResult } from "@hsa/ig-bridge";
import type { ScoutInput, ScoutReel } from "@hsa/shared/schemas";
import { runScoutBatch, SCOUT_BATCH } from "../agents/scout";
import { callBridge } from "../bridge-call";
import { check, enqueue, getHotel, updateHotel, type WebReel } from "../db";
import { BridgeCallError, FatalError } from "../errors";
import { allocate } from "../quota";
import type { JobCtx, JobHandler } from "../types";
import { llmCtx } from "./common";

type Sheet = BridgeResult<"ig.coverSheet">["sheet"];

/** Tile labels as drawn on the sheet: tiles[].index is 1-based (EXT contract), matching the Scout prompt. */
export function tileLabels(sheet: Sheet): Map<string, number> {
  return new Map(sheet.tiles.filter((t) => t.code && t.index >= 1).map((t) => [t.code!, t.index]));
}

/** Contact sheet of covers (extension fetches from the IG CDN; no page action, no budget). null = none usable. */
async function coverSheet(ctx: JobCtx, batch: WebReel[]): Promise<Sheet | null> {
  const withCover = batch.filter((r) => r.cover_url);
  if (!withCover.length) return null;
  try {
    const res = await callBridge(ctx, { kind: "ig.coverSheet", reels: withCover.map((r) => ({ code: r.ig_code, coverUrl: r.cover_url! })) });
    if (res.missing.length) ctx.log.warn({ missing: res.missing }, "covers missing from sheet");
    return res.sheet;
  } catch (err) {
    if (err instanceof BridgeCallError && !err.retryable && err.code !== "NO_FOLDER") {
      ctx.log.warn({ err }, "cover sheet failed; scouting from captions only");
      return null;
    }
    throw err;
  }
}

/**
 * Scout covers (one sheet per 20 reels), store scout fields, run quota, set coverage/verdict/status,
 * mark picks + pick_rank, enqueue download_reel (or inspect_and_cut when the raw file is already local) per pick.
 * Reels already scouted are not sent to the model again (retry-safe, no double cost).
 */
export const handleScoutReels: JobHandler<"scout_reels"> = async (job, ctx) => {
  const db = ctx.supabase;
  const hotel = await getHotel(db, job.payload.hotelId);
  if (!hotel.ig_handle || !hotel.ig_account_type) throw new FatalError(`hotel ${hotel.portal_id} has no IG account`);
  const reels = check(
    await db.from("reels").select("*").eq("hotel_id", hotel.id).eq("discarded", false).order("created_at", { ascending: true }),
    "load reels",
  ) as WebReel[];

  const current = { id: hotel.id, status: hotel.status };
  if (current.status !== "scouting") await updateHotel(ctx, current, { status: "scouting" });

  const results = new Map<string, ScoutReel>();
  for (const r of reels) {
    if (r.scouted_at) results.set(r.id, { code: r.ig_code, category: r.scout_category, rejectReasons: r.scout_rejects as ScoutReel["rejectReasons"], score: r.scout_score ?? 0 });
  }
  const todo = reels.filter((r) => !r.scouted_at);

  for (let i = 0; i < todo.length; i += SCOUT_BATCH) {
    const batch = todo.slice(i, i + SCOUT_BATCH);
    const sheet = await coverSheet(ctx, batch);
    const labels = sheet ? tileLabels(sheet) : new Map<string, number>();
    const onSheet = batch.filter((r) => labels.has(r.ig_code)).sort((a, b) => labels.get(a.ig_code)! - labels.get(b.ig_code)!);
    const offSheet = batch.filter((r) => !labels.has(r.ig_code));
    let next = Math.max(0, ...labels.values());
    const ordered = [...onSheet.map((r) => ({ r, tile: labels.get(r.ig_code)! })), ...offSheet.map((r) => ({ r, tile: ++next }))];
    if (offSheet.length) ctx.log.warn({ codes: offSheet.map((r) => r.ig_code) }, "reels without a cover tile; caption only");

    const input: ScoutInput = {
      hotelName: hotel.name,
      city: hotel.city,
      handle: hotel.ig_handle,
      accountType: hotel.ig_account_type,
      reels: ordered.map(({ r, tile }) => ({ tile, code: r.ig_code, caption: r.caption ? r.caption.slice(0, 300) : null, durationS: r.duration_s })),
    };
    const out = await runScoutBatch(input, sheet?.jpegB64, llmCtx(job, ctx));
    const byCode = new Map(out.output.reels.map((s) => [s.code, s]));
    const now = new Date().toISOString();
    for (const r of batch) {
      const s = byCode.get(r.ig_code) ?? { code: r.ig_code, category: null, rejectReasons: ["generic" as const], score: 0 };
      if (!byCode.has(r.ig_code)) ctx.log.warn({ code: r.ig_code }, "scout omitted reel; marking unusable");
      results.set(r.id, s);
      check(
        await db.from("reels").update({ scout_category: s.category, scout_rejects: s.rejectReasons, scout_score: s.score, scouted_at: now }).eq("id", r.id),
        "update reel scout fields",
      );
    }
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
    await updateHotel(ctx, current, { coverage: alloc.coverage, verdict: "skip", status: "skipped" });
    return;
  }
  await updateHotel(ctx, current, { coverage: alloc.coverage, verdict: "go", status: "sourcing" });
  const byId = new Map(reels.map((r) => [r.id, r]));
  for (const p of alloc.picks) {
    const reel = byId.get(p.id)!;
    const base = { hotelId: hotel.id, reelId: reel.id, category: p.category, slot: p.slot!, version: 1 };
    if (reel.raw_local) await enqueue(db, { type: "inspect_and_cut", payload: base });
    else await enqueue(db, { type: "download_reel", payload: { ...base, igCode: reel.ig_code } });
  }
};
