import type { BridgeResult } from "@hsa/ig-bridge";
import type { CategorySlug } from "@hsa/shared/rules";
import type { KeepSegment } from "@hsa/shared/schemas";
import { callBridge } from "../bridge-call";
import { check, enqueue, type CutResult, type WebReel } from "../db";
import { BridgeCallError } from "../errors";
import type { JobCtx } from "../types";

export type Inspection = BridgeResult<"reel.inspect">;

/** Raw file gone (cleaned or another machine): mark raw_local=false and queue a fresh download for the same slot. */
export async function requeueDownload(ctx: JobCtx, hotelId: string, reel: WebReel, category: CategorySlug, slot: number, version: number): Promise<void> {
  check(await ctx.supabase.from("reels").update({ raw_local: false }).eq("id", reel.id), "update reel raw_local");
  const jobId = await enqueue(ctx.supabase, { type: "download_reel", payload: { hotelId, reelId: reel.id, igCode: reel.ig_code, category, slot, version } });
  ctx.log.warn({ igCode: reel.ig_code, downloadJobId: jobId || null }, "raw reel not in local folder; download requeued");
}

/** reel.inspect; NOT_DOWNLOADED -> null (caller requeues the download). */
export async function inspectReel(ctx: JobCtx, hotelId: string, reel: WebReel): Promise<Inspection | null> {
  try {
    return await callBridge(ctx, { kind: "reel.inspect", hotelId, code: reel.ig_code });
  } catch (err) {
    if (err instanceof BridgeCallError && err.code === "NOT_DOWNLOADED") return null;
    throw err;
  }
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
