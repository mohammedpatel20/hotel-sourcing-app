// All reads/writes the UI does, via supabase-js with the user's session (RLS) and the web_* RPCs (DB CONTRACT).
import { CATEGORIES, type CategorySlug } from "@hsa/shared/rules";
import type { QcAction } from "@hsa/shared/schemas";
import { check, DbError, supabase } from "./supabase";
import { createLogger } from "./log";
import type { AppMeta, HotelListItem, Profile, QcClip, Role, WebClip, WebHotel, WebJob, WebReel, WorkerRow } from "./types";

const log = createLogger("data");

export const clipLabel = (slug: CategorySlug, slot: number) => `${slug} ${String(slot).padStart(2, "0")}`;

// ---------------- hotels ----------------
export async function listHotels(opts: { scope: "mine" | "all"; userId: string; q?: string; status?: string }): Promise<HotelListItem[]> {
  // hotel_summary (security_invoker view) carries owner_id since ARC migration 20261207000001.
  let q = supabase.from("hotel_summary").select("*").order("created_at", { ascending: false }).limit(5000);
  if (opts.scope === "mine") q = q.eq("owner_id", opts.userId);
  if (opts.status) q = q.eq("status", opts.status);
  const term = opts.q?.trim().replace(/[%,()*]/g, " ").trim();
  if (term) q = q.or(`name.ilike.%${term}%,portal_id.ilike.%${term}%`);
  const rows = check(await q) as HotelListItem[];
  return rows.map((r) => ({ ...r, cost_usd: Number(r.cost_usd ?? 0) }));
}

export interface CategoryGroup { slug: CategorySlug; name: string; quota: number; clips: QcClip[] }
export interface HotelDetail { hotel: WebHotel; reels: WebReel[]; categories: CategoryGroup[]; jobs: WebJob[]; costUsd: number }

/** Current version per (category, slot), newest version first. */
export function currentClips(clips: WebClip[]): QcClip[] {
  const sorted = [...clips].sort((a, b) => b.version - a.version);
  const seen = new Set<string>();
  const out: QcClip[] = [];
  for (const c of sorted) {
    const k = `${c.category}:${c.slot}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...c, categorySlug: c.category, label: clipLabel(c.category, c.slot) });
  }
  return out.sort((a, b) => a.slot - b.slot);
}

export async function getHotel(id: string): Promise<HotelDetail | null> {
  const hotel = check(await supabase.from("hotels").select("*").eq("id", id).maybeSingle()) as WebHotel | null;
  if (!hotel) return null;
  const [reels, clips, jobs, cost] = await Promise.all([
    supabase.from("reels").select("*").eq("hotel_id", id).order("scout_category").order("pick_rank", { nullsFirst: false }),
    supabase.from("clips").select("*").eq("hotel_id", id),
    supabase.from("jobs").select("*").eq("hotel_id", id).order("created_at", { ascending: false }).limit(50),
    supabase.from("hotel_costs").select("cost_usd").eq("hotel_id", id).maybeSingle(),
  ]);
  const cur = currentClips(check(clips) as WebClip[]);
  return {
    hotel,
    reels: check(reels) as WebReel[],
    jobs: check(jobs) as WebJob[],
    costUsd: Number((cost.data as { cost_usd?: number } | null)?.cost_usd ?? 0),
    categories: CATEGORIES.map((c) => ({ slug: c.slug, name: c.name, quota: c.quota, clips: cur.filter((x) => x.category === c.slug) })),
  };
}

// ---------------- review queue ----------------
export type QueueItem = QcClip & { hotel: { id: string; name: string; portal_id: string; owner_id: string | null }; reel: { ig_url: string; ig_code: string } | null };

/** Own pending clips (hotels owned by the caller) that have a local file. Oldest first. */
export async function reviewQueue(userId: string, limit = 50): Promise<{ items: QueueItem[]; total: number }> {
  const { data, error, count } = await supabase
    .from("clips")
    .select("*, hotel:hotels!inner(id, name, portal_id, owner_id), reel:reels(ig_url, ig_code)", { count: "exact" })
    .eq("hotel.owner_id", userId)
    .eq("qc_status", "pending")
    .not("local_name", "is", null)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new DbError(error.message, error.code);
  const items = (data ?? []).map((c) => {
    const row = c as WebClip & { hotel: QueueItem["hotel"]; reel: QueueItem["reel"] };
    return { ...row, categorySlug: row.category, label: clipLabel(row.category, row.slot) } as QueueItem;
  });
  return { items, total: count ?? items.length };
}

// ---------------- QC ----------------
export class ConflictError extends Error {}

export async function applyQcAction(input: { clipId: string; action: QcAction; rating: number | null; remark: string | null; rejectCode: string | null }) {
  const started = performance.now();
  const { data, error } = await supabase.rpc("web_apply_qc_action", {
    p_clip_id: input.clipId,
    p_action: input.action,
    p_rating: input.rating,
    p_remark: input.remark,
    p_reject_code: input.rejectCode,
  });
  log.info({ clipId: input.clipId, kind: "qc_action", action: input.action, ok: !error, durationMs: Math.round(performance.now() - started) }, "qc action");
  if (error) {
    if (error.code === "HS409") throw new ConflictError(error.message);
    if (error.code === "P0002") throw new ConflictError("Clip not found");
    throw new DbError(error.message, error.code);
  }
  const res = (data ?? {}) as { clip?: WebClip; enqueued_job_id?: string | null };
  return { clip: res.clip ?? null, enqueuedJobId: res.enqueued_job_id ?? null };
}

/**
 * Re-cut a clip whose file is not on this computer (hotel reassigned: files stay on the previous owner's disk).
 * Queues download_reel for the same reel/slot with version + 1; the pipeline then downloads into this computer's
 * folder and inspect_and_cut makes a new pending version. Own dedupe key so it does not collide with the done
 * original download_reel:{reelId}.
 */
export async function recutClip(clip: Pick<WebClip, "id" | "hotel_id" | "reel_id" | "category" | "slot" | "version">): Promise<string | null> {
  const reel = check(await supabase.from("reels").select("ig_code").eq("id", clip.reel_id).maybeSingle()) as { ig_code: string } | null;
  if (!reel) throw new DbError("Reel not found", "P0002");
  const payload = { hotelId: clip.hotel_id, reelId: clip.reel_id, igCode: reel.ig_code, category: clip.category, slot: clip.slot, version: clip.version + 1 };
  const row = check(await supabase.rpc("web_enqueue_job", { p_type: "download_reel", p_payload: payload, p_dedupe_key: `recut:${clip.id}`, p_not_before: null })) as { id?: string } | null;
  log.info({ clipId: clip.id, hotelId: clip.hotel_id, jobId: row?.id ?? null, kind: "recut" }, "re-cut queued");
  return row?.id ?? null;
}

// ---------------- import ----------------
export interface ImportRow { portalId: string; name: string; city: string | null; country: string | null; igHint: string | null }
export async function importHotels(rows: ImportRow[]): Promise<{ inserted: number; skipped: number }> {
  const res = check(await supabase.rpc("web_import_hotels", { p_rows: rows })) as { inserted?: number; skipped?: number | unknown[] } | null;
  const skipped = Array.isArray(res?.skipped) ? res.skipped.length : Number(res?.skipped ?? 0);
  log.info({ inserted: res?.inserted ?? 0, skipped, kind: "import" }, "hotels imported");
  return { inserted: Number(res?.inserted ?? 0), skipped };
}

// ---------------- jobs ----------------
export type JobWithHotel = WebJob & { hotel: { name: string; portal_id: string; owner_id: string | null } | null };
export async function listJobs(opts: { scope: "mine" | "all"; userId: string; limit?: number }): Promise<JobWithHotel[]> {
  let q = supabase
    .from("jobs")
    .select(`*, hotel:hotels${opts.scope === "mine" ? "!inner" : ""}(name, portal_id, owner_id)`)
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? 200);
  if (opts.scope === "mine") q = q.eq("hotel.owner_id", opts.userId);
  return check(await q) as JobWithHotel[];
}

/** Retry via `web_retry_job` (owner/admin). Fallback for older DBs without it: enqueue a fresh job with the same type + payload. */
export async function retryJob(j: WebJob): Promise<void> {
  const r = await supabase.rpc("web_retry_job", { p_id: j.id });
  if (!r.error) return;
  if (r.error.code !== "PGRST202" && r.error.code !== "42883") throw new DbError(r.error.message, r.error.code);
  check(await supabase.rpc("web_enqueue_job", { p_type: j.type, p_payload: j.payload, p_dedupe_key: null, p_not_before: null }));
}

// ---------------- team ----------------
export async function listProfiles(): Promise<Profile[]> {
  return check(await supabase.from("profiles").select("*").order("created_at")) as Profile[];
}
export async function updateProfile(userId: string, patch: Partial<Pick<Profile, "role" | "active" | "display_name">>): Promise<void> {
  check(await supabase.from("profiles").update(patch).eq("user_id", userId));
}
export async function assignHotel(hotelId: string, ownerId: string): Promise<void> {
  check(await supabase.rpc("web_assign_hotel", { p_hotel_id: hotelId, p_owner: ownerId }));
  log.info({ hotelId, ownerId }, "hotel reassigned");
}
export async function hotelsBrief(): Promise<{ id: string; name: string; portal_id: string; owner_id: string | null; status: string }[]> {
  return check(await supabase.from("hotels").select("id, name, portal_id, owner_id, status").order("name").limit(5000)) as never;
}
export const ROLES: Role[] = ["admin", "reviewer", "sourcer"];

/** user_costs view (llm cost per user per day). Columns read defensively. */
export interface UserCost { user_id: string; day: string; cost_usd: number; llm_calls: number }
export async function userCosts(): Promise<UserCost[]> {
  const { data, error } = await supabase.from("user_costs").select("*").limit(2000);
  if (error) {
    log.warn({ err: error.message }, "user_costs unavailable");
    return [];
  }
  return (data ?? []).map((r: Record<string, unknown>) => ({
    user_id: String(r.user_id ?? ""),
    day: String(r.day ?? r.date ?? ""),
    cost_usd: Number(r.cost_usd ?? 0),
    llm_calls: Number(r.llm_calls ?? 0),
  }));
}

// ---------------- settings ----------------
export async function getAppMeta(): Promise<AppMeta | null> {
  const { data, error } = await supabase.from("app_meta").select("*").eq("id", 1).maybeSingle();
  if (error) {
    log.warn({ err: error.message }, "app_meta unavailable");
    return null;
  }
  return data as AppMeta | null;
}
export async function myWorkers(userId: string): Promise<WorkerRow[]> {
  return check(await supabase.from("workers").select("*").eq("user_id", userId).order("last_seen", { ascending: false })) as WorkerRow[];
}
