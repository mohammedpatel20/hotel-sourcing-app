import type { ClipRow, KeepSegment } from "@hsa/shared/schemas";
import { runReviser } from "../agents/reviser";
import { check, clipIdFor, findClip, getHotel, getReel, insertCutClip, replaceClipReel } from "../db";
import { FatalError, RetryableError } from "../errors";
import type { JobHandler } from "../types";
import { llmCtx } from "./common";
import { cutClip, frameTimes, inspectReel, requeueDownload } from "./clip_common";

/**
 * Mo's remark + previous cuts + frames -> Reviser. replace:true -> web_replace_clip_reel (like a QC reject);
 * else clip.cut with the new cuts -> new clips row version + 1 (same reel, same slot).
 */
export const handleReviseClip: JobHandler<"revise_clip"> = async (job, ctx) => {
  const db = ctx.supabase;
  const { hotelId, clipId, remark } = job.payload;
  const clip = check(await db.from("clips").select("*").eq("id", clipId).maybeSingle(), "load clip") as ClipRow | null;
  if (!clip) throw new FatalError(`clip ${clipId} not found`);
  const nextVersion = clip.version + 1;
  if (await findClip(db, hotelId, clip.category, clip.slot, nextVersion)) {
    ctx.log.info({ clipId, nextVersion }, "newer version already exists; nothing to do");
    return;
  }
  if (clip.qc_status !== "needs_editing") {
    ctx.log.warn({ clipId, qcStatus: clip.qc_status }, "clip is not needs_editing; skipping revise");
    return;
  }
  const hotel = await getHotel(db, hotelId);
  const reel = await getReel(db, clip.reel_id);

  const insp = await inspectReel(ctx, hotelId, reel);
  if (!insp) {
    await requeueDownload(ctx, hotelId, reel, clip.category, clip.slot, clip.version);
    throw new RetryableError("raw reel not local; download requeued, revise retries later", { delayS: 120 });
  }
  const { output } = await runReviser(
    {
      remark,
      category: clip.category,
      durationS: insp.checks.durationS,
      previous: { cuts: clip.cuts as KeepSegment[], issues: clip.issues },
      frameTimesS: frameTimes(insp),
    },
    insp.sheet.jpegB64,
    llmCtx(job, ctx),
  );
  if (output.replace) {
    ctx.log.info({ clipId, issues: output.issues }, "reviser: cannot fix by trimming; replacing reel");
    await replaceClipReel(ctx, clip.id, "revise_replace");
    return;
  }
  const newId = await clipIdFor(hotelId, clip.category, clip.slot, nextVersion);
  const res = await cutClip(ctx, hotelId, reel.ig_code, newId, nextVersion, output.cuts);
  if (!res.ok) {
    if (res.reason === "not_downloaded") {
      await requeueDownload(ctx, hotelId, reel, clip.category, clip.slot, clip.version);
      throw new RetryableError("raw reel not local; download requeued, revise retries later", { delayS: 120 });
    }
    ctx.log.info({ detail: res.detail }, "revised clip fails spec; replacing reel");
    await replaceClipReel(ctx, clip.id, "revise_spec_failed");
    return;
  }
  await insertCutClip(ctx, { hotel, reel, category: clip.category, slot: clip.slot, version: nextVersion }, newId, output.cuts, output.issues, res.cut);
};
