// Clip files live on the hotel owner's disk. After an admin reassigns a hotel (web_assign_hotel clears clips.local_name
// and reels.raw_local), the new owner's pipeline re-creates the files on this computer: re-download the raw reel and
// re-cut the SAME cut points into the same clip id/version (no LLM call, no new clip row, QC state kept).
//   ensureClipLocal: one clip (export_hotel uses it for every approved clip before hotel.export).
//   materializeNext: idle-time sweep of the loop: pending/approved clips of my not-exported hotels with no local file.
import type { CategorySlug } from "@hsa/shared/rules";
import type { KeepSegment } from "@hsa/shared/schemas";
import { callBridge } from "./bridge-call";
import { check, getReel, replaceClipReel } from "./db";
import { BridgeCallError } from "./errors";
import { cutClip, ensureRawLocal } from "./handlers/clip_common";
import type { JobCtx } from "./types";

export interface MaterialClip {
  id: string;
  hotel_id: string;
  reel_id: string;
  category: CategorySlug;
  slot: number;
  version: number;
  qc_status: string;
  cuts: unknown;
  local_name: string | null;
}
export const MATERIAL_COLS = "id, hotel_id, reel_id, category, slot, version, qc_status, cuts, local_name";

/** clip.read of 1 byte: is the clip file in this computer's folder? */
export async function clipFileExists(ctx: JobCtx, hotelId: string, localName: string): Promise<boolean> {
  try {
    await callBridge(ctx, { kind: "clip.read", hotelId, localName, offset: 0, length: 1 });
    return true;
  } catch (err) {
    if (err instanceof BridgeCallError && err.code === "NOT_DOWNLOADED") return false;
    throw err;
  }
}

/**
 * The clip's file on this computer: present -> its name; else re-cut from the raw reel (downloaded inline when missing)
 * with the stored cuts and update local_name/size/sha. null = cannot be re-created (reel gone on IG, spec failure).
 */
export async function ensureClipLocal(ctx: JobCtx, clip: MaterialClip): Promise<string | null> {
  const hotelId = clip.hotel_id;
  if (clip.local_name && (await clipFileExists(ctx, hotelId, clip.local_name))) return clip.local_name;
  const t0 = performance.now();
  const clog = ctx.log.child({ clipId: clip.id, hotelId });
  const cuts = (Array.isArray(clip.cuts) ? clip.cuts : []) as KeepSegment[];
  if (!cuts.length) {
    clog.warn("clip has no cut points; cannot re-create it");
    return null;
  }
  const reel = await getReel(ctx.supabase, clip.reel_id);
  const download = async () => {
    const ok = await ensureRawLocal(ctx, hotelId, reel);
    if (!ok) clog.warn({ igCode: reel.ig_code }, "reel gone on Instagram; clip cannot be re-created on this computer");
    return ok;
  };
  if (!reel.raw_local && !(await download())) return null;
  let res = await cutClip(ctx, hotelId, reel.ig_code, clip.id, clip.version, cuts);
  if (!res.ok && res.reason === "not_downloaded") {
    // raw_local was stale (raw cleaned up on this computer)
    if (!(await download())) return null;
    res = await cutClip(ctx, hotelId, reel.ig_code, clip.id, clip.version, cuts);
  }
  if (!res.ok) {
    clog.warn({ reason: res.reason, detail: res.detail }, "re-cut failed; clip not on this computer");
    return null;
  }
  const { localName, sizeBytes, sha256 } = res.cut;
  check(await ctx.supabase.from("clips").update({ local_name: localName, size_bytes: sizeBytes, sha256 }).eq("id", clip.id), "update clip file");
  clip.local_name = localName;
  clog.info({ localName, sizeBytes, version: clip.version, durationMs: Math.round(performance.now() - t0) }, "clip re-created on this computer");
  return localName;
}

/**
 * Re-create one missing clip file of the caller's hotels (pending first, then approved; exported hotels are skipped:
 * a re-export re-creates its clips). Returns true when it worked on a clip (call again), false when nothing is left.
 * `skip` collects clips that cannot be re-created this session. A pending clip whose reel is gone gets a replacement reel.
 */
export async function materializeNext(ctx: JobCtx, skip: Set<string>): Promise<boolean> {
  const db = ctx.supabase;
  const hotels = check(await db.from("hotels").select("id, status").eq("owner_id", ctx.userId), "load my hotels") as { id: string; status: string }[];
  // A hotel whose account or reels could not be read waits for the user; do not ask Instagram for its old reels one by one.
  const stuck = check(await db.from("jobs").select("hotel_id").eq("status", "failed").in("type", ["find_account", "list_reels", "download_reel"]), "load failed jobs") as { hotel_id: string }[];
  const ids = hotels.filter((h) => h.status !== "exported" && !stuck.some((j) => j.hotel_id === h.id)).map((h) => h.id);
  if (!ids.length) return false;
  const rows = check(
    await db.from("clips").select(MATERIAL_COLS).in("hotel_id", ids).in("qc_status", ["pending", "approved"]).is("local_name", null),
    "load clips without a local file",
  ) as MaterialClip[];
  const clip = rows.filter((c) => !skip.has(c.id)).sort((a, b) => Number(a.qc_status !== "pending") - Number(b.qc_status !== "pending"))[0];
  if (!clip) return false;
  ctx.log.info({ clipId: clip.id, hotelId: clip.hotel_id, qcStatus: clip.qc_status, left: rows.length }, "re-creating clip file on this computer");
  if (await ensureClipLocal(ctx, clip)) return true;
  skip.add(clip.id);
  if (clip.qc_status === "pending") await replaceClipReel(ctx, clip.id, "rematerialize_failed");
  return true;
}
