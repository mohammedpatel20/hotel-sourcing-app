import { runInspector } from "../agents/inspector";
import { advanceStatus, clipIdFor, ensureReplaced, findClip, getHotel, getReel, insertCutClip, rejectAndReplace, type ClipTarget } from "../db";
import { RetryableError } from "../errors";
import type { JobHandler } from "../types";
import { llmCtx } from "./common";
import { cutClip, frameTimes, inspectReel } from "./clip_common";

/**
 * reel.inspect (local checks + frame sheet; raw missing on this computer -> downloaded inline, gone on IG -> replace) -> hard rejects (rules.ts codes) from local checks: rejected clip + replace (no LLM);
 * else Inspector -> keep: clip.cut -> clips row (pending, local_name/size/sha/poster); not usable: rejected + replace.
 * Payload category decides slot and naming; Inspector category is advisory.
 */
export const handleInspectAndCut: JobHandler<"inspect_and_cut"> = async (job, ctx) => {
  const db = ctx.supabase;
  const { hotelId, reelId, category, slot, version } = job.payload;
  const existing = await findClip(db, hotelId, category, slot, version);
  if (existing) {
    ctx.log.info({ slot, version, qcStatus: existing.qc_status }, "clip already exists for slot/version (retry)");
    await ensureReplaced(ctx, existing, "retry_after_crash");
    return;
  }
  const hotel = await getHotel(db, hotelId);
  const reel = await getReel(db, reelId);
  const target: ClipTarget = { hotel, reel, category, slot, version };

  const insp = await inspectReel(ctx, hotelId, reel);
  if (!insp) return rejectAndReplace(ctx, target, [], "download_not_found");
  const { checks, sheet } = insp;
  ctx.log.info({ durationS: checks.durationS, width: checks.width, height: checks.height, hardRejects: checks.hardRejects, sceneCuts: checks.sceneCutsS.length }, "local checks");
  if (checks.hardRejects.length) {
    await rejectAndReplace(ctx, target, checks.hardRejects, "local_checks");
    return;
  }

  const { output } = await runInspector(
    { category, durationS: checks.durationS, width: checks.width, height: checks.height, frameTimesS: frameTimes(insp) },
    sheet.jpegB64,
    checks,
    llmCtx(job, ctx),
  );
  if (output.category && output.category !== category) {
    ctx.log.info({ payloadCategory: category, inspectorCategory: output.category }, "inspector category differs (advisory only)");
  }
  if (!output.keep) {
    await rejectAndReplace(ctx, target, output.issues, "inspector_reject");
    return;
  }

  const clipId = await clipIdFor(hotelId, category, slot, version);
  const res = await cutClip(ctx, hotelId, reel.ig_code, clipId, version, output.cuts);
  if (!res.ok) {
    if (res.reason === "not_downloaded") throw new RetryableError("raw reel vanished between inspect and cut");
    // spec.pass=false (e.g. source below 720x1280) or SPEC_FAILED (over size after the bitrate ladder): unusable reel
    ctx.log.info({ detail: res.detail }, "encoded clip fails spec; next reel for the slot");
    await rejectAndReplace(ctx, target, ["low_quality"], `spec_failed: ${res.detail}`.slice(0, 200));
    return;
  }
  await insertCutClip(ctx, target, clipId, output.cuts, output.issues, res.cut);
  await advanceStatus(ctx, { id: hotel.id, status: hotel.status }, "reviewing", ["sourcing", "scouting"]);
};
