import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BUCKETS, storagePath, type CategorySlug } from "@hsa/shared/rules";
import type { HotelRow, KeepSegment, ReelRow } from "@hsa/shared/schemas";
import type { Json } from "@hsa/shared";
import { FatalError, RetryableError, type Db, type JobContext } from "@hsa/shared/jobs";
import { INSPECT_COLS, INSPECT_PCTS, INSPECT_TILE_WIDTH } from "../agents/inspector";
import { checkSpec, encode, sampleFrames, type FrameSheet } from "../media";
import { check, download, isUniqueViolation, upload } from "./common";

export async function getReel(db: Db, id: string): Promise<ReelRow> {
  const r = check(await db.from("reels").select("*").eq("id", id).maybeSingle(), "load reel");
  if (!r) throw new FatalError(`reel ${id} not found`);
  return r as ReelRow;
}

export async function downloadRaw(db: Db, reel: ReelRow, dir: string): Promise<string> {
  if (!reel.raw_path) throw new RetryableError(`reel ${reel.ig_code} has no raw_path yet`);
  return download(db, BUCKETS.raw, reel.raw_path, join(dir, `${reel.ig_code}.mp4`));
}

/** Frame contact sheet for Inspector/Reviser; also stored in `frames` for debugging. */
export async function frameSheet(db: Db, ctx: JobContext, hotel: HotelRow, reel: ReelRow, raw: string, name: string): Promise<FrameSheet> {
  const fs = await sampleFrames(raw, INSPECT_PCTS, INSPECT_TILE_WIDTH, { cols: INSPECT_COLS, log: ctx.log });
  await upload(db, BUCKETS.frames, storagePath.grid(hotel.portal_id, name), fs.sheet, "image/jpeg");
  return fs;
}

export async function clipExists(db: Db, hotelId: string, category: CategorySlug, slot: number, version: number): Promise<boolean> {
  const rows = check(
    await db.from("clips").select("id").eq("hotel_id", hotelId).eq("category", category).eq("slot", slot).eq("version", version),
    "check clip",
  ) as { id: string }[] | null;
  return (rows?.length ?? 0) > 0;
}

export interface ClipTarget {
  hotel: HotelRow;
  reel: ReelRow;
  category: CategorySlug;
  slot: number;
  version: number;
}

/** trim + encode (CRF ladder) + checkSpec + upload to `clips` + insert clips row (qc pending). Returns clip id. */
export async function cutAndStore(db: Db, ctx: JobContext, t: ClipTarget, raw: string, dir: string, cuts: KeepSegment[], issues: string[]): Promise<string | null> {
  const out = join(dir, `clip_v${t.version}.mp4`);
  const enc = await encode(raw, out, cuts, ctx.log);
  const spec = await checkSpec(out, ctx.log);
  if (!spec.ok) throw new FatalError(`encoded clip fails spec: ${spec.problems.join("; ")}`);
  const path = storagePath.clip(t.hotel.portal_id, t.category, t.slot, t.version);
  await upload(db, BUCKETS.clips, path, await readFile(out), "video/mp4");
  const res = await db
    .from("clips")
    .insert({
      hotel_id: t.hotel.id,
      reel_id: t.reel.id,
      category: t.category,
      slot: t.slot,
      version: t.version,
      cuts: cuts as unknown as Json,
      issues,
      storage_path: path,
      duration_s: Math.round(enc.durationS * 100) / 100,
      size_bytes: enc.sizeBytes,
      width: enc.width,
      height: enc.height,
      crf: enc.crf,
      qc_status: "pending",
    })
    .select("id")
    .single();
  if (isUniqueViolation(res.error)) {
    ctx.log.info({ slot: t.slot, version: t.version }, "clip row already exists (retry); keeping it");
    return null;
  }
  const row = check(res, "insert clip") as { id: string };
  ctx.log.info({ clipId: row.id, path, crf: enc.crf, sizeBytes: enc.sizeBytes, durationS: enc.durationS }, "clip stored");
  await ctx.emit("clip_created", { clipId: row.id, category: t.category, slot: t.slot, version: t.version, crf: enc.crf, sizeBytes: enc.sizeBytes });
  return row.id;
}

/** Record an unusable reel as a rejected clip row, then replace_clip_reel (next same-category reel, version + 1). */
export async function rejectAndReplace(db: Db, ctx: JobContext, t: ClipTarget, issues: string[], reason: string): Promise<void> {
  const res = await db
    .from("clips")
    .insert({
      hotel_id: t.hotel.id, reel_id: t.reel.id, category: t.category, slot: t.slot, version: t.version,
      cuts: [] as unknown as Json, issues, qc_status: "rejected", remark: `auto: ${reason}`,
    })
    .select("id")
    .single();
  if (isUniqueViolation(res.error)) {
    const existing = await findClip(db, t.hotel.id, t.category, t.slot, t.version);
    if (existing) await ensureReplaced(db, ctx, existing, reason);
    return;
  }
  const clipId = (check(res, "insert rejected clip") as { id: string }).id;
  await replace(db, ctx, clipId, reason, issues);
}

export interface ExistingClip {
  id: string;
  reel_id: string;
  qc_status: string;
}

export async function findClip(db: Db, hotelId: string, category: CategorySlug, slot: number, version: number): Promise<ExistingClip | null> {
  const rows = check(
    await db.from("clips").select("id, reel_id, qc_status").eq("hotel_id", hotelId).eq("category", category).eq("slot", slot).eq("version", version),
    "load clip",
  ) as ExistingClip[] | null;
  return rows?.[0] ?? null;
}

/**
 * Retry safety (REV S1): a rejected clip whose reel is not yet discarded means the previous attempt crashed between
 * the rejected-clip insert and replace_clip_reel. replace_clip_reel discards the reel, so this runs at most once per clip.
 */
export async function ensureReplaced(db: Db, ctx: JobContext, clip: ExistingClip, reason: string): Promise<void> {
  if (clip.qc_status !== "rejected") return;
  const reel = check(await db.from("reels").select("discarded").eq("id", clip.reel_id).maybeSingle(), "load reel") as { discarded: boolean } | null;
  if (!reel || reel.discarded) return;
  ctx.log.warn({ clipId: clip.id }, "rejected clip was never replaced (earlier attempt crashed); replacing now");
  await replace(db, ctx, clip.id, reason, []);
}

async function replace(db: Db, ctx: JobContext, clipId: string, reason: string, issues: string[]): Promise<void> {
  const jobId = check(await db.rpc("replace_clip_reel", { p_clip_id: clipId, p_reason: reason }), "replace_clip_reel");
  ctx.log.info({ clipId, reason, issues, nextJobId: jobId }, jobId ? "reel replaced" : "no replacement reel; slot unfilled");
}
