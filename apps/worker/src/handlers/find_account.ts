import type { JobHandler } from "@hsa/shared/jobs";
import { runFinder } from "../agents/finder";
import { enqueue, getHotel, llmCtx, updateHotel } from "./common";

/** Finder: hotel -> official IG account. hotel/chain -> enqueue list_reels; none -> verdict not_found. */
export const handleFindAccount: JobHandler<"find_account"> = async (job, ctx) => {
  const db = ctx.supabase;
  const hotel = await getHotel(db, job.payload.hotelId);

  let handle = hotel.ig_handle;
  let accountType = hotel.ig_account_type;
  if (!handle || !accountType || accountType === "none") {
    if (hotel.status === "new") await updateHotel(db, ctx, hotel, { status: "finding" });
    const r = await runFinder(
      { hotelName: hotel.name, city: hotel.city, country: hotel.country, igHint: hotel.ig_hint, candidates: [] },
      llmCtx(job, ctx),
    );
    handle = r.output.handle;
    accountType = r.output.accountType;
    ctx.log.info({ handle, accountType, confidence: r.output.confidence, evidence: r.output.evidence }, "finder result");
  } else {
    ctx.log.info({ handle, accountType }, "hotel already has an account; skipping Finder");
  }

  const current = { id: hotel.id, status: hotel.status === "new" ? ("finding" as const) : hotel.status };
  if (accountType === "none" || !handle) {
    await updateHotel(db, ctx, current, { ig_handle: null, ig_account_type: "none", verdict: "not_found", status: "not_found" });
    return;
  }
  await updateHotel(db, ctx, current, { ig_handle: handle, ig_account_type: accountType, status: "listing" });
  await enqueue(db, { type: "list_reels", payload: { hotelId: hotel.id, handle, limit: 60 } });
};
