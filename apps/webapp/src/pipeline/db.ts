// Supabase helpers for handlers (user session + RLS; RPC names = DB CONTRACT in docs/web/TASKS_WEB.md).
// Supabase errors are retryable unless the row is missing.
import type { CategorySlug } from "@hsa/shared/rules";
import { enqueueArgs, type HotelRow, type HotelStatus, type JobSpec, type KeepSegment, type ReelRow } from "@hsa/shared/schemas";
import { FatalError, RetryableError } from "./errors";
import { sha256Hex } from "./llm";
import type { Db, JobCtx } from "./types";

type PgError = { message: string; code?: string } | null;

export type WebHotel = HotelRow & { owner_id?: string | null };
export type WebReel = ReelRow & { raw_local?: boolean };

export function check<T>(res: { data: T; error: PgError }, what: string): T {
  if (res.error) throw new RetryableError(`${what}: ${res.error.message}`, { cause: res.error });
  return res.data;
}
export const isUniqueViolation = (e: PgError) => e?.code === "23505";

export async function getHotel(db: Db, id: string): Promise<WebHotel> {
  const h = check(await db.from("hotels").select("*").eq("id", id).maybeSingle(), "load hotel");
  if (!h) throw new FatalError(`hotel ${id} not found`);
  return h as WebHotel;
}

export async function getReel(db: Db, id: string): Promise<WebReel> {
  const r = check(await db.from("reels").select("*").eq("id", id).maybeSingle(), "load reel");
  if (!r) throw new FatalError(`reel ${id} not found`);
  return r as WebReel;
}

type HotelPatch = Partial<Pick<HotelRow, "status" | "ig_handle" | "ig_account_type" | "coverage" | "verdict">> & { ig_source?: string | null };
export async function updateHotel(ctx: JobCtx, hotel: { id: string; status: HotelStatus }, patch: HotelPatch): Promise<void> {
  check(await ctx.supabase.from("hotels").update(patch).eq("id", hotel.id), "update hotel");
  if (patch.status && patch.status !== hotel.status) {
    ctx.log.info({ from: hotel.status, to: patch.status }, "hotel status");
    await ctx.emit("hotel_status", { hotelId: hotel.id, from: hotel.status, to: patch.status });
    hotel.status = patch.status;
  }
}

/** Set status only when the hotel is in one of `from` (never move a hotel backwards). */
export async function advanceStatus(ctx: JobCtx, hotel: { id: string; status: HotelStatus }, to: HotelStatus, from: HotelStatus[]): Promise<void> {
  if (from.includes(hotel.status)) await updateHotel(ctx, hotel, { status: to });
}

/** web_enqueue_job with the canonical dedupe key. Returns the job id ("" if none returned). */
export async function enqueue(db: Db, spec: JobSpec, opts: { notBefore?: string; dedupeKey?: string } = {}): Promise<string> {
  const { p_type, p_payload, p_dedupe_key } = enqueueArgs(spec);
  const res = await db.rpc("web_enqueue_job", {
    p_type,
    p_payload,
    p_dedupe_key: opts.dedupeKey ?? p_dedupe_key ?? null,
    ...(opts.notBefore ? { p_not_before: opts.notBefore } : {}),
  });
  const row = check(res, `enqueue ${spec.type}`) as { id?: string } | { id?: string }[] | null;
  return (Array.isArray(row) ? row[0]?.id : row?.id) ?? "";
}

/**
 * ASSUMPTION (HANDOFF open issue): ARC grants this to authenticated with an owner check (owns_hotel + web_trust).
 * In 20261207000002 it exists but is revoked from authenticated.
 */
export const RPC_REPLACE_CLIP_REEL = "web_replace_clip_reel";

/** Reject the clip's reel and pick the next same-category reel (version + 1) or record the slot unfilled. */
export async function replaceClipReel(ctx: JobCtx, clipId: string, reason: string): Promise<string | null> {
  const jobId = check(await ctx.supabase.rpc(RPC_REPLACE_CLIP_REEL, { p_clip_id: clipId, p_reason: reason }), RPC_REPLACE_CLIP_REEL) as string | null;
  ctx.log.info({ clipId, reason, nextJobId: jobId }, jobId ? "reel replaced" : "no replacement reel; slot unfilled");
  return jobId;
}

/** Deterministic clip id per (hotel, category, slot, version): a retried cut overwrites the same file. */
export async function clipIdFor(hotelId: string, category: CategorySlug, slot: number, version: number): Promise<string> {
  const h = await sha256Hex(`clip:${hotelId}:${category}:${slot}:${version}`);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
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

export interface ClipTarget {
  hotel: WebHotel;
  reel: WebReel;
  category: CategorySlug;
  slot: number;
  version: number;
}

/** Record an unusable reel as a rejected clip row, then web_replace_clip_reel. Retry-safe. */
export async function rejectAndReplace(ctx: JobCtx, t: ClipTarget, issues: string[], reason: string): Promise<void> {
  const id = await clipIdFor(t.hotel.id, t.category, t.slot, t.version);
  const res = await ctx.supabase
    .from("clips")
    .insert({ id, hotel_id: t.hotel.id, reel_id: t.reel.id, category: t.category, slot: t.slot, version: t.version, cuts: [], issues, qc_status: "rejected", remark: `auto: ${reason}` })
    .select("id")
    .single();
  if (isUniqueViolation(res.error)) {
    const existing = await findClip(ctx.supabase, t.hotel.id, t.category, t.slot, t.version);
    if (existing) await ensureReplaced(ctx, existing, reason);
    return;
  }
  check(res, "insert rejected clip");
  ctx.log.info({ clipId: id, issues, reason }, "reel unusable; rejected clip recorded");
  await replaceClipReel(ctx, id, reason);
}

/** A rejected clip whose reel is not discarded = earlier attempt crashed before the replace; replace now (once). */
export async function ensureReplaced(ctx: JobCtx, clip: ExistingClip, reason: string): Promise<void> {
  if (clip.qc_status !== "rejected") return;
  const reel = check(await ctx.supabase.from("reels").select("discarded").eq("id", clip.reel_id).maybeSingle(), "load reel") as { discarded: boolean } | null;
  if (!reel || reel.discarded) return;
  ctx.log.warn({ clipId: clip.id }, "rejected clip was never replaced (earlier attempt crashed); replacing now");
  await replaceClipReel(ctx, clip.id, reason);
}

export interface CutResult {
  localName: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationS: number;
  sha256: string;
  posterJpegB64: string;
  bitrateKbps: number;
}

/** clips.poster_b64 check constraint. */
export const POSTER_MAX_CHARS = 60_000;

/** Insert the pending clip row for a cut clip. Returns false if the row already exists (retry). */
export async function insertCutClip(ctx: JobCtx, t: ClipTarget, clipId: string, cuts: KeepSegment[], issues: string[], cut: CutResult): Promise<boolean> {
  const poster = cut.posterJpegB64.length <= POSTER_MAX_CHARS ? cut.posterJpegB64 : null;
  if (!poster) ctx.log.warn({ clipId, chars: cut.posterJpegB64.length }, "poster too large; stored without poster");
  const res = await ctx.supabase
    .from("clips")
    .insert({
      id: clipId,
      hotel_id: t.hotel.id,
      reel_id: t.reel.id,
      category: t.category,
      slot: t.slot,
      version: t.version,
      cuts,
      issues,
      local_name: cut.localName,
      size_bytes: cut.sizeBytes,
      sha256: cut.sha256,
      poster_b64: poster,
      duration_s: Math.round(cut.durationS * 100) / 100,
      width: cut.width,
      height: cut.height,
      qc_status: "pending",
    })
    .select("id")
    .single();
  if (isUniqueViolation(res.error)) {
    ctx.log.info({ slot: t.slot, version: t.version }, "clip row already exists (retry); keeping it");
    return false;
  }
  check(res, "insert clip");
  ctx.log.info({ clipId, localName: cut.localName, sizeBytes: cut.sizeBytes, durationS: cut.durationS, bitrateKbps: cut.bitrateKbps }, "clip stored");
  await ctx.emit("clip_created", { clipId, category: t.category, slot: t.slot, version: t.version, sizeBytes: cut.sizeBytes, bitrateKbps: cut.bitrateKbps });
  return true;
}
