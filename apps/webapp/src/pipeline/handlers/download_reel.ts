import { igCall, igCost, takeBudget } from "../bridge-call";
import { check, enqueue, getHotel, getReel, rejectAndReplace } from "../db";
import { BridgeCallError, RetryableError } from "../errors";
import type { JobHandler } from "../types";

/** reel.download (best mp4 -> raw/{hotelId}/{code}.mp4 in the local folder) -> reels.raw_local -> enqueue inspect_and_cut. */
export const handleDownloadReel: JobHandler<"download_reel"> = async (job, ctx) => {
  const { hotelId, reelId, igCode, category, slot, version } = job.payload;
  const db = ctx.supabase;
  const reel = await getReel(db, reelId);
  if (reel.discarded) {
    ctx.log.info({ igCode }, "reel was discarded meanwhile; nothing to do");
    return;
  }
  let dl;
  // Budget per real IG request (M3): nothing up front when the raw file should already be local.
  const cost = igCost({ kind: "reel.download" }, { rawLocal: reel.raw_local === true });
  try {
    dl = await igCall(ctx, { kind: "reel.download", hotelId, code: igCode }, { cost });
  } catch (err) {
    if (!(err instanceof BridgeCallError) || err.code !== "IG_NOT_FOUND") throw err;
    const hotel = await getHotel(db, hotelId);
    await rejectAndReplace(ctx, { hotel, reel, category, slot, version }, [], "download_not_found");
    return;
  }
  if (cost === 0 && !dl.alreadyPresent) {
    // raw_local was stale: the extension did fetch from Instagram. Charge it now; exhaustion only pauses IG.
    await takeBudget(ctx, 1).catch((err: unknown) => {
      if (!(err instanceof RetryableError)) throw err;
    });
  }
  ctx.log.info({ igCode, width: dl.width, height: dl.height, durationS: dl.durationS, sizeBytes: dl.sizeBytes, alreadyPresent: dl.alreadyPresent }, "reel downloaded");
  check(
    await db.from("reels").update({ raw_local: true, downloaded_at: new Date().toISOString(), width: dl.width, height: dl.height, duration_s: dl.durationS }).eq("id", reelId),
    "update reel",
  );
  const inspectJobId = await enqueue(db, { type: "inspect_and_cut", payload: { hotelId, reelId, category, slot, version } });
  await ctx.emit("reel_downloaded", { igCode, localName: dl.localName, width: dl.width, height: dl.height, durationS: dl.durationS, inspectJobId: inspectJobId || null });
};
