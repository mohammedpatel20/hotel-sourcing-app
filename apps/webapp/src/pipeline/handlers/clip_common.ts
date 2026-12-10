import type { BridgeResult } from "@hsa/ig-bridge";
import type { KeepSegment } from "@hsa/shared/schemas";
import { callBridge, igCall, igCost, takeBudget } from "../bridge-call";
import { check, type CutResult, type WebReel } from "../db";
import { BridgeCallError, RetryableError } from "../errors";
import type { JobCtx } from "../types";

export type Inspection = BridgeResult<"reel.inspect">;

export type Download = BridgeResult<"reel.download">;

/**
 * Raw reel into this computer's folder (reel.download, budgeted) and reels.raw_local=true. null = the reel is gone on
 * Instagram (IG_NOT_FOUND). Used inline whenever a media step finds the raw missing (cleaned, or the hotel was
 * reassigned and the files are on the previous owner's disk): re-enqueueing download_reel would hit its done dedupe key.
 */
export async function ensureRawLocal(ctx: JobCtx, hotelId: string, reel: WebReel): Promise<Download | null> {
  if (ctx.igReady && !ctx.igReady()) {
    throw new RetryableError("raw reel not on this computer and Instagram is not usable now", { delayS: 300, keepAttempt: true });
  }
  // Budget per real IG request (M3): nothing up front when the raw file should already be local.
  const cost = igCost({ kind: "reel.download" }, { rawLocal: reel.raw_local === true });
  let dl: Download;
  try {
    dl = await igCall(ctx, { kind: "reel.download", hotelId, code: reel.ig_code }, { cost });
  } catch (err) {
    if (err instanceof BridgeCallError && err.code === "IG_NOT_FOUND") return null;
    throw err;
  }
  if (cost === 0 && !dl.alreadyPresent) {
    // raw_local was stale: the extension did fetch from Instagram. Charge it now; exhaustion only pauses IG.
    await takeBudget(ctx, 1).catch((err: unknown) => {
      if (!(err instanceof RetryableError)) throw err;
    });
  }
  check(
    await ctx.supabase.from("reels").update({ raw_local: true, downloaded_at: new Date().toISOString(), width: dl.width, height: dl.height, duration_s: dl.durationS }).eq("id", reel.id),
    "update reel",
  );
  reel.raw_local = true;
  ctx.log.info({ igCode: reel.ig_code, width: dl.width, height: dl.height, durationS: dl.durationS, sizeBytes: dl.sizeBytes, alreadyPresent: dl.alreadyPresent }, "reel downloaded");
  return dl;
}

/** reel.inspect; raw not on this computer -> download it inline and inspect again. null = reel gone on Instagram. */
export async function inspectReel(ctx: JobCtx, hotelId: string, reel: WebReel): Promise<Inspection | null> {
  const inspect = () => callBridge(ctx, { kind: "reel.inspect", hotelId, code: reel.ig_code });
  try {
    return await inspect();
  } catch (err) {
    if (!(err instanceof BridgeCallError) || err.code !== "NOT_DOWNLOADED") throw err;
  }
  ctx.log.info({ igCode: reel.ig_code }, "raw reel not on this computer; downloading it");
  if (!(await ensureRawLocal(ctx, hotelId, reel))) return null;
  return inspect();
}

export function frameTimes(insp: Inspection): number[] {
  return insp.sheet.tiles.map((t) => t.tS).filter((t): t is number => typeof t === "number" && t >= 0);
}

export type CutOutcome = { ok: true; cut: CutResult } | { ok: false; reason: "not_downloaded" | "spec_failed"; detail: string };

/** clip.cut; SPEC_FAILED / failed spec -> spec_failed, NOT_DOWNLOADED -> not_downloaded. */
export async function cutClip(ctx: JobCtx, hotelId: string, code: string, clipId: string, version: number, cuts: KeepSegment[]): Promise<CutOutcome> {
  try {
    const res = await callBridge(ctx, { kind: "clip.cut", hotelId, code, clipId, version, segments: cuts.map((c) => ({ startS: c.start, endS: c.end })) });
    if (!res.spec.pass) return { ok: false, reason: "spec_failed", detail: res.spec.failures.join("; ") };
    return { ok: true, cut: res };
  } catch (err) {
    if (err instanceof BridgeCallError && err.code === "SPEC_FAILED") return { ok: false, reason: "spec_failed", detail: err.message };
    if (err instanceof BridgeCallError && err.code === "NOT_DOWNLOADED") return { ok: false, reason: "not_downloaded", detail: err.message };
    throw err;
  }
}
