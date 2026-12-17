import { check, enqueue, getHotel, getReel, rejectAndReplace } from "../db";
import { FatalError } from "../errors";
import type { JobHandler } from "../types";
import { ensureRawLocal } from "./clip_common";

/** reel.download (best mp4 -> raw/{hotelId}/{code}.mp4 in the local folder) -> reels.raw_local -> enqueue inspect_and_cut. */
export const handleDownloadReel: JobHandler<"download_reel"> = async (job, ctx) => {
  const { hotelId, reelId, igCode, category, slot, version } = job.payload;
  const db = ctx.supabase;
  const reel = await getReel(db, reelId);
  if (reel.discarded) {
    ctx.log.info({ igCode }, "reel was discarded meanwhile; nothing to do");
    return;
  }
  const dl = await ensureRawLocal(ctx, hotelId, reel);
  if (!dl) {
    const hotel = await getHotel(db, hotelId);
    const others = check(await db.from("reels").select("downloaded_at, discard_reason").eq("hotel_id", hotelId), "load reels") as { downloaded_at: string | null; discard_reason: string | null }[];
    const gone = others.filter((r) => r.discard_reason === "download_not_found" || r.discard_reason === "rematerialize_failed").length;
    if (gone >= 2 && !others.some((r) => r.downloaded_at)) throw new FatalError("none of this hotel's reels exist on Instagram");
    await rejectAndReplace(ctx, { hotel, reel, category, slot, version }, [], "download_not_found");
    return;
  }
  const inspectJobId = await enqueue(db, { type: "inspect_and_cut", payload: { hotelId, reelId, category, slot, version } });
  await ctx.emit("reel_downloaded", { igCode, localName: dl.localName, width: dl.width, height: dl.height, durationS: dl.durationS, inspectJobId: inspectJobId || null });
};
