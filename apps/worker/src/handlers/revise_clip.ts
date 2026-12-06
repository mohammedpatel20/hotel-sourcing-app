import type { ClipRow, KeepSegment } from "@hsa/shared/schemas";
import { FatalError, type JobHandler } from "@hsa/shared/jobs";
import { runReviser } from "../agents/reviser";
import { check, getHotel, llmCtx, withTmp } from "./common";
import { clipExists, cutAndStore, downloadRaw, frameSheet, getReel } from "./clip_common";

/**
 * Mo's remark + previous cuts + frames -> Reviser.
 * replace:true -> replace_clip_reel (same as QC reject, ADR-002 §2); else new cuts -> new clips row version + 1 (same reel).
 */
export const handleReviseClip: JobHandler<"revise_clip"> = async (job, ctx) => {
  const db = ctx.supabase;
  const { hotelId, clipId, remark } = job.payload;
  const clip = check(await db.from("clips").select("*").eq("id", clipId).maybeSingle(), "load clip") as ClipRow | null;
  if (!clip) throw new FatalError(`clip ${clipId} not found`);
  const nextVersion = clip.version + 1;
  if (await clipExists(db, hotelId, clip.category, clip.slot, nextVersion)) {
    ctx.log.info({ clipId, nextVersion }, "newer version already exists; nothing to do");
    return;
  }
  if (clip.qc_status !== "needs_editing") {
    ctx.log.warn({ clipId, qcStatus: clip.qc_status }, "clip is not needs_editing; skipping revise");
    return;
  }
  const hotel = await getHotel(db, hotelId);
  const reel = await getReel(db, clip.reel_id);

  await withTmp(async (dir) => {
    const raw = await downloadRaw(db, reel, dir);
    const sheet = await frameSheet(db, ctx, hotel, reel, raw, `revise_${reel.ig_code}_v${nextVersion}`);
    const { output } = await runReviser(
      {
        remark,
        category: clip.category,
        durationS: sheet.durationS,
        previous: { cuts: clip.cuts as KeepSegment[], issues: clip.issues },
        frameTimesS: sheet.timesS,
      },
      sheet.sheet,
      llmCtx(job, ctx),
    );
    if (output.replace) {
      const jobId = check(await db.rpc("replace_clip_reel", { p_clip_id: clip.id, p_reason: "revise_replace" }), "replace_clip_reel");
      ctx.log.info({ clipId, nextJobId: jobId, issues: output.issues }, "reviser: cannot fix by trimming; reel replaced");
      return;
    }
    await cutAndStore(
      db,
      ctx,
      { hotel, reel, category: clip.category, slot: clip.slot, version: nextVersion },
      raw,
      dir,
      output.cuts,
      output.issues,
    );
  });
};
