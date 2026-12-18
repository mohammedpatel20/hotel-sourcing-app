import type { JobHandler } from "@hsa/shared/jobs";
import { runInspector } from "../agents/inspector";
import { assertVerticalSource, probe, SpecError } from "../media";
import { advanceStatus, getHotel, llmCtx, withTmp } from "./common";
import { cutAndStore, ensureReplaced, findClip, downloadRaw, frameSheet, getReel, rejectAndReplace, type ClipTarget } from "./clip_common";

const SPEC_ISSUE: Record<SpecError["code"], string> = {
  landscape: "landscape",
  aspect: "landscape",
  low_quality: "low_quality",
  size: "low_quality",
  cuts: "transition",
};

/**
 * raw reel -> frames sheet -> Inspector -> keep: trim/encode/upload + clips row (pending);
 * not usable (Inspector keep=false, or source not vertical 9:16 / below 720p): rejected clip row + replace_clip_reel.
 * Payload category decides slot and file name (ADR-002 §3); Inspector category is advisory.
 */
export const handleInspectAndCut: JobHandler<"inspect_and_cut"> = async (job, ctx) => {
  const db = ctx.supabase;
  const { hotelId, reelId, category, slot, version } = job.payload;
  const hotel = await getHotel(db, hotelId);
  const existing = await findClip(db, hotelId, category, slot, version);
  if (existing) {
    ctx.log.info({ slot, version, qcStatus: existing.qc_status }, "clip already exists for slot/version (retry)");
    await ensureReplaced(db, ctx, existing, "retry_after_crash");
    // hotel status (sourcing -> reviewing) is decided by check_hotel_complete after complete_job (REV S11)
    return;
  }
  const reel = await getReel(db, reelId);
  const target: ClipTarget = { hotel, reel, category, slot, version };

  await withTmp(async (dir) => {
    const raw = await downloadRaw(db, reel, dir);
    const info = await probe(raw, ctx.log);
    try {
      assertVerticalSource(info);
    } catch (err) {
      if (!(err instanceof SpecError)) throw err;
      ctx.log.info({ reason: err.message }, "source fails spec; skipping Inspector");
      await rejectAndReplace(db, ctx, target, [SPEC_ISSUE[err.code]], `spec_${err.code}`);
      return;
    }

    const sheet = await frameSheet(db, ctx, hotel, reel, raw, `inspect_${reel.ig_code}_v${version}`);
    const { output } = await runInspector(
      { category, durationS: sheet.durationS, width: info.width, height: info.height, frameTimesS: sheet.timesS },
      sheet.sheet,
      llmCtx(job, ctx),
    );
    if (output.category && output.category !== category) {
      ctx.log.info({ payloadCategory: category, inspectorCategory: output.category }, "inspector category differs (advisory only)");
    }
    if (!output.keep) {
      await rejectAndReplace(db, ctx, target, output.issues, "inspector_reject");
      return;
    }
    try {
      await cutAndStore(db, ctx, target, raw, dir, output.cuts, output.issues);
    } catch (err) {
      if (!(err instanceof SpecError) || err.code === "cuts") throw err;
      await rejectAndReplace(db, ctx, target, [SPEC_ISSUE[err.code]], `spec_${err.code}`);
      return;
    }
    await advanceStatus(db, ctx, hotel, "reviewing", ["sourcing", "scouting"]);
  });
};
