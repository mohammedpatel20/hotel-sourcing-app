import type { BridgeResult } from "@hsa/ig-bridge";
import type { FinderInput } from "@hsa/shared/schemas";
import { parseIgHandle } from "../../lib/format";
import { nameMatch, runFinder } from "../agents/finder";
import { callBridge, igCall, LeaseLostError } from "../bridge-call";
import { enqueue, getHotel, updateHotel } from "../db";
import { BridgeCallError } from "../errors";
import type { JobCtx, JobHandler } from "../types";
import { IG_HANDLE_RE, llmCtx } from "./common";

const MAX_CANDIDATES = 8;

type Candidate = BridgeResult<"ig.search">["candidates"][number];

/** The account, null = it does not exist or is private, "unknown" = Instagram did not answer the check (do not block on it). */
async function lookUp(ctx: JobCtx, username: string): Promise<Candidate | "unknown" | null> {
  try {
    const { profile } = await igCall(ctx, { kind: "ig.profile", username });
    ctx.log.info({ username, private: profile.isPrivate, followers: profile.followers }, "profile checked");
    return profile.isPrivate ? null : profile;
  } catch (err) {
    if (!(err instanceof BridgeCallError)) throw err;
    ctx.log.info({ username, err }, "profile check failed");
    return err.code === "IG_NOT_FOUND" ? null : "unknown";
  }
}

/**
 * The hotel's website (via Google) links its Instagram. Accounts linked from the website are checked on Instagram in the
 * order of how well they match the hotel name; Google's own Instagram results count only with a clear name match.
 * null = nothing usable (no permission, no website, no link): the other ways run.
 */
async function viaWebsite(ctx: JobCtx, hotel: { name: string; city: string | null; country: string | null }): Promise<{ profile: Candidate; website: string } | null> {
  let r;
  try {
    r = await callBridge(ctx, { kind: "web.findInstagram", hotelName: hotel.name.slice(0, 200), city: hotel.city, country: hotel.country });
  } catch (err) {
    if (err instanceof LeaseLostError) throw err;
    ctx.log.info({ err }, "website lookup not available");
    return null;
  }
  ctx.log.info({ website: r.website, fromWebsite: r.fromWebsite, fromGoogle: r.fromGoogle, detail: r.detail }, "website lookup");
  const score = (h: string) => nameMatch(hotel.name, { handle: h });
  const tries = [...[...r.fromWebsite].sort((a, b) => score(b) - score(a)), ...r.fromGoogle.filter((h) => score(h) >= 0.75 && !r.fromWebsite.includes(h))].slice(0, 3);
  for (const h of tries) {
    const p = await lookUp(ctx, h);
    if (p === "unknown") return { profile: { username: h, fullName: null, isVerified: false, followers: null, bio: null, externalUrl: null, isPrivate: false }, website: r.website ?? "google" };
    if (p) return { profile: p, website: r.fromWebsite.includes(h) ? r.website! : "google results" };
  }
  return null;
}

/** Name + city, then the name alone. Search not working = no candidates: the user is asked for the account (no silent retries). */
async function search(ctx: JobCtx, name: string, city: string | null): Promise<Candidate[]> {
  for (const query of new Set([[name, city].filter(Boolean).join(" "), name])) {
    try {
      const { candidates } = await igCall(ctx, { kind: "ig.search", query: query.slice(0, 120) });
      if (candidates.length) return candidates;
    } catch (err) {
      if (!(err instanceof BridgeCallError) || err.code === "INTERNAL") throw err; // network trouble: retry later
      ctx.log.warn({ query, err }, "instagram search failed");
    }
  }
  return [];
}

/** account given with the hotel, else ig.search -> Finder (Haiku) -> ig.profile check -> hotel/chain: enqueue list_reels; none/missing/private: not_found. */
export const handleFindAccount: JobHandler<"find_account"> = async (job, ctx) => {
  const db = ctx.supabase;
  const hotel = await getHotel(db, job.payload.hotelId);
  const current = { id: hotel.id, status: hotel.status };

  let handle = hotel.ig_handle;
  let source: string | null = null;
  let accountType = hotel.ig_account_type;
  if (!handle || !accountType || accountType === "none") {
    if (current.status === "new") await updateHotel(ctx, current, { status: "finding" });
    const hint = parseIgHandle(hotel.ig_hint);
    let found: BridgeResult<"ig.search">["candidates"] = [];
    if (hint) {
      const known = await lookUp(ctx, hint);
      if (known === "unknown") found = [{ username: hint, fullName: null, isVerified: false, followers: null, bio: null, externalUrl: null, isPrivate: false }];
      else if (known) found = [known];
    }
    const hintWorks = found.length > 0;
    // Best evidence after a given account: the Instagram link on the hotel's own website (found through Google).
    let trusted: string | null = hintWorks ? hint : null;
    source = hintWorks ? "import" : null;
    if (!trusted) {
      const site = await viaWebsite(ctx, hotel);
      if (site) {
        found = [site.profile];
        trusted = site.profile.username;
        source = `website ${site.website}`;
      }
    }
    if (!trusted) {
      found = await search(ctx, hotel.name, hotel.city);
      source = "search";
    }
    const candidates: FinderInput["candidates"] = found
      .filter((c) => !c.isPrivate)
      .slice(0, MAX_CANDIDATES)
      .map((c) => ({
        handle: c.username,
        ...(c.fullName ? { fullName: c.fullName } : {}),
        ...(c.bio ? { bio: c.bio.slice(0, 300) } : {}),
        ...(c.followers !== null ? { followers: c.followers } : {}),
      }));
    ctx.log.info({ hint, candidates: candidates.length }, "account candidates");
    if (!candidates.length) {
      handle = null;
      accountType = "none";
    } else {
      const r = await runFinder({ hotelName: hotel.name, city: hotel.city, country: hotel.country, igHint: trusted, candidates }, llmCtx(job, ctx));
      handle = r.output.handle;
      accountType = r.output.accountType;
      ctx.log.info({ handle, accountType, confidence: r.output.confidence, evidence: r.output.evidence }, "finder result");
      if (trusted) {
        handle = trusted; // given with the hotel or linked from its website: use it; the Finder only tells hotel from chain
        if (accountType === "none") accountType = "hotel";
        if (source?.startsWith("website") && nameMatch(hotel.name, { handle: trusted }) < 0.34) accountType = "chain"; // brand account
      }
    }
    if (handle && !IG_HANDLE_RE.test(handle)) {
      ctx.log.warn({ handle }, "finder handle is not a valid IG handle");
      handle = null;
    }
    if (handle && !trusted && !(await lookUp(ctx, handle))) handle = null;
  } else {
    ctx.log.info({ handle, accountType }, "hotel already has an account; skipping Finder");
  }

  if (current.status === "new") current.status = "finding";
  if (accountType === "none" || !handle || !accountType) {
    await updateHotel(ctx, current, { ig_handle: null, ig_account_type: "none", verdict: "not_found", status: "not_found" });
    return;
  }
  await updateHotel(ctx, current, { ig_handle: handle, ig_account_type: accountType, status: "listing", ...(source ? { ig_source: source } : {}) });
  await enqueue(db, { type: "list_reels", payload: { hotelId: hotel.id, handle, limit: 60 } }, { dedupeKey: `list_reels:${hotel.id}:${job.id}` });
};
