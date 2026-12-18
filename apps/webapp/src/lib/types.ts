// Row shapes the UI reads (DB CONTRACT in docs/web/TASKS_WEB.md, ARC section). Base rows from @hsa/shared/schemas
// plus the web columns. Replace with generated types (@hsa/shared/db-types) once ARC regenerates them.
import type { CategorySlug, SubmitCheck } from "@hsa/shared/rules";
import type { ClipRow, HotelRow, HotelStatus, JobRow, QcStatus, ReelRow, Verdict } from "@hsa/shared/schemas";

export type Role = "admin" | "reviewer" | "sourcer";
export interface Profile { user_id: string; display_name: string | null; role: Role; active: boolean; created_at: string }

export type WebHotel = HotelRow & { owner_id: string | null; ig_source?: string | null };
export type WebReel = ReelRow & { raw_local: boolean };
export type WebClip = ClipRow & { local_name: string | null; sha256: string | null; poster_b64: string | null; checks: SubmitCheck[] };
export type WebJob = JobRow;

export interface HotelListItem {
  id: string; portal_id: string; name: string; city: string | null; country: string | null; ig_handle: string | null;
  verdict: Verdict | null; status: HotelStatus; coverage: number | null; owner_id: string | null;
  clips_total: number; clips_pending: number; clips_approved: number; clips_needs_editing: number; clips_rejected: number;
  active_jobs: number; failed_jobs: number; cost_usd: number; created_at: string;
}

export interface WorkerRow {
  id: string; user_id: string; browser: string | null; ext_version: string | null; app_version: string | null;
  last_seen: string | null; ig_status: "ok" | "logged_out" | "challenge" | "rate_limited" | "unknown" | null;
  ig_paused_until: string | null; requests_day: string | null; requests_today: number; daily_budget: number;
}

export interface AppMeta { id: 1; min_ext_version: string | null; latest_ext_version: string | null; ext_download_url: string | null; min_app_version: string | null }

/** A clip as shown in QC: current version of a slot. */
export type QcClip = WebClip & { label: string; categorySlug: CategorySlug };
export type { QcStatus };
