import type { FinderInput } from "@hsa/shared/schemas";
import { runFinder } from "../agents/finder";
import { igCall } from "../bridge-call";
import { enqueue, getHotel, updateHotel } from "../db";
import { BridgeCallError } from "../errors";
import type { JobHandler } from "../types";
import { IG_HANDLE_RE, llmCtx } from "./common";

const MAX_CANDIDATES = 8;

/** ig.search -> Finder (Haiku) -> ig.profile check -> hotel/chain: enqueue list_reels; none/missing/private: not_found. */
export const handleFindAccount: JobHandler<"find_account"> = async (job, ctx) => {
  const db = ctx.supabase;
  const hotel = await getHotel(db, job.payload.hotelId);
  const current = { id: hotel.id, status: hotel.status };

  let handle = hotel.ig_handle;
  let accountType = hotel.ig_account_type;
  if (!handle || !accountType || accountType === "none") {
    if (current.status === "new") await updateHotel(ctx, current, { status: "finding" });
    const hint = hotel.ig_hint?.replace(/^@/, "").trim() ?? "";
    const query = (hint || [hotel.name, hotel.city].filter(Boolean).join(" ")).slice(0, 120);
    const search = await igCall(ctx, { kind: "ig.search", query });
    const candidates: FinderInput["candidates"] = search.candidates
      .filter((c) => !c.isPrivate)
      .slice(0, MAX_CANDIDATES)
      .map((c) => ({
        handle: c.username,
        ...(c.fullName ? { fullName: c.fullName } : {}),
        ...(c.bio ? { bio: c.bio.slice(0, 300) } : {}),
        ...(c.followers !== null ? { followers: c.followers } : {}),
      }));
    ctx.log.info({ query, candidates: candidates.length }, "ig search done");
    const r = await runFinder({ hotelName: hotel.name, city: hotel.city, country: hotel.country, igHint: hotel.ig_hint, candidates }, llmCtx(job, ctx));
    handle = r.output.handle;
    accountType = r.output.accountType;
    ctx.log.info({ handle, accountType, confidence: r.output.confidence, evidence: r.output.evidence }, "finder result");

    if (handle && accountType !== "none") {
      if (!IG_HANDLE_RE.test(handle)) {
        ctx.log.warn({ handle }, "finder handle is not a valid IG handle");
        handle = null;
      } else {
        try {
          const { profile } = await igCall(ctx, { kind: "ig.profile", username: handle });
          if (profile.isPrivate) {
            ctx.log.info({ handle }, "account is private; not usable");
            handle = null;
          } else {
            ctx.log.info({ handle, reelCount: profile.reelCount, followers: profile.followers, verified: profile.isVerified }, "profile checked");
          }
        } catch (err) {
          if (!(err instanceof BridgeCallError) || err.code !== "IG_NOT_FOUND") throw err;
          ctx.log.info({ handle }, "finder handle does not exist");
          handle = null;
        }
      }
    }
  } else {
    ctx.log.info({ handle, accountType }, "hotel already has an account; skipping Finder");
  }

  if (current.status === "new") current.status = "finding";
  if (accountType === "none" || !handle || !accountType) {
    await updateHotel(ctx, current, { ig_handle: null, ig_account_type: "none", verdict: "not_found", status: "not_found" });
    return;
  }
  await updateHotel(ctx, current, { ig_handle: handle, ig_account_type: accountType, status: "listing" });
  await enqueue(db, { type: "list_reels", payload: { hotelId: hotel.id, handle, limit: 60 } });
};
