import { igCall } from "../bridge-call";
import { advanceStatus, check, enqueue, getHotel } from "../db";
import type { JobHandler } from "../types";

/** ig.listReels -> upsert reels rows (cover_url kept for Scout's cover sheet) -> enqueue scout_reels. */
export const handleListReels: JobHandler<"list_reels"> = async (job, ctx) => {
  const { hotelId, limit } = job.payload;
  const db = ctx.supabase;
  const hotel = await getHotel(db, hotelId);
  const handle = hotel.ig_handle ?? job.payload.handle; // the user may have corrected the account meanwhile
  const current = { id: hotel.id, status: hotel.status };
  await advanceStatus(ctx, current, "listing", ["new", "finding"]);

  const { reels } = await igCall(ctx, { kind: "ig.listReels", username: handle, limit });
  ctx.log.info({ handle, count: reels.length }, "reels listed");
  const rows = reels.map((r) => ({
    hotel_id: hotelId,
    ig_code: r.code,
    ig_url: r.url,
    cover_url: r.coverUrl && /^https?:/.test(r.coverUrl) ? r.coverUrl : null,
    caption: r.caption,
    duration_s: r.durationS,
    taken_at: r.takenAt,
  }));
  if (rows.length) check(await db.from("reels").upsert(rows, { onConflict: "hotel_id,ig_code" }), "upsert reels");

  // Reels dropped when the account was changed by hand are this account's after all.
  if (rows.length) check(await db.from("reels").update({ discarded: false, discard_reason: null }).eq("hotel_id", hotelId).eq("discard_reason", "account_changed").in("ig_code", rows.map((r) => r.ig_code)), "restore reels");

  const scoutJobId = await enqueue(db, { type: "scout_reels", payload: { hotelId } }, { dedupeKey: `scout_reels:${hotelId}:${job.id}` });
  await advanceStatus(ctx, current, "scouting", ["new", "finding", "listing"]);
  await ctx.emit("reels_listed", { handle, reels: reels.length, covers: rows.filter((r) => r.cover_url).length, scoutJobId: scoutJobId || null });
};
