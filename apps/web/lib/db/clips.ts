import { clipFileName, type CategorySlug, type ClipRow, type QcActionInput, type ReviewQueueItem } from "@hsa/shared";
import { check, HttpError, type Db } from "@/lib/server/http";
import { signClipUrl, signClipUrls } from "./signed-url";

export async function reviewQueue(db: Db, opts: { hotelId?: string; limit: number }) {
  let q = db
    .from("clips_current")
    .select("*", { count: "exact" })
    .eq("qc_status", "pending")
    .not("storage_path", "is", null)
    .order("created_at", { ascending: true })
    .limit(opts.limit);
  if (opts.hotelId) q = q.eq("hotel_id", opts.hotelId);
  const { data, error, count } = await q;
  if (error) throw new Error(error.message);
  const clips = (data ?? []) as unknown as ClipRow[];
  if (!clips.length) return { clips: [] as ReviewQueueItem[], total: count ?? 0 };

  const [hotels, reels, urls] = await Promise.all([
    db.from("hotels").select("id, portal_id, name, city").in("id", [...new Set(clips.map((c) => c.hotel_id))]),
    db.from("reels").select("id, ig_code, ig_url, duration_s").in("id", [...new Set(clips.map((c) => c.reel_id))]),
    signClipUrls(db, clips.map((c) => c.storage_path!)),
  ]);
  const hmap = new Map((check(hotels) ?? []).map((h) => [h.id, h]));
  const rmap = new Map((check(reels) ?? []).map((r) => [r.id, r]));
  const items = clips.flatMap((c) => {
    const hotel = hmap.get(c.hotel_id);
    const reel = rmap.get(c.reel_id);
    if (!hotel || !reel) return [];
    return [{
      ...c,
      url: urls.get(c.storage_path!) ?? null,
      fileName: clipFileName(hotel.portal_id, c.category as CategorySlug, c.slot),
      hotel,
      reel,
    } satisfies ReviewQueueItem];
  });
  return { clips: items, total: count ?? items.length };
}

/** Calls apply_qc_action (atomic). P0002 -> 404, HS409 -> 409. */
export async function applyQcAction(db: Db, input: QcActionInput) {
  const { data, error } = await db.rpc("apply_qc_action", {
    p_clip_id: input.clipId,
    p_action: input.action,
    p_rating: input.rating,
    p_remark: input.remark,
  });
  if (error) {
    if (error.code === "P0002") throw new HttpError("not_found", "Clip not found");
    if (error.code === "HS409") throw new HttpError("conflict", error.message);
    throw new Error(error.message);
  }
  const res = data as unknown as { clip: ClipRow; enqueued_job_id: string | null };
  return { clip: res.clip, enqueuedJobId: res.enqueued_job_id };
}

export async function clipSignedUrl(db: Db, id: string) {
  const clip = check(await db.from("clips").select("storage_path").eq("id", id).maybeSingle());
  if (!clip?.storage_path) throw new HttpError("not_found", "Clip has no file");
  const signed = await signClipUrl(db, clip.storage_path);
  if (!signed) throw new HttpError("not_found", "Clip file not found in storage");
  return signed;
}
