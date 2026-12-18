import { z } from "zod";
import { CATEGORY_SLUGS, REJECT_CODES } from "../rules";

// Mirrors CHECK constraints in supabase/migrations/20261206000001_schema.sql.
export const Category = z.enum(CATEGORY_SLUGS);
export type Category = z.infer<typeof Category>;

export const RejectCode = z.enum(REJECT_CODES);
export type RejectCode = z.infer<typeof RejectCode>;

export const HotelStatus = z.enum([
  "new", "finding", "listing", "scouting", "sourcing", "reviewing", "exporting", "exported", "skipped", "not_found",
  "no_usable_clips", // terminal: go hotel, nothing approved and nothing left to review or source (migration 000006)
]);
/** Statuses where the pipeline has finished with the hotel. */
export const TERMINAL_HOTEL_STATUSES = ["exported", "skipped", "not_found", "no_usable_clips"] as const satisfies readonly HotelStatus[];
export type HotelStatus = z.infer<typeof HotelStatus>;

export const Verdict = z.enum(["go", "skip", "not_found"]);
export type Verdict = z.infer<typeof Verdict>;

export const AccountType = z.enum(["hotel", "chain", "none"]);
export type AccountType = z.infer<typeof AccountType>;

export const QcStatus = z.enum(["pending", "approved", "needs_editing", "rejected"]);
export type QcStatus = z.infer<typeof QcStatus>;

export const QcAction = z.enum(["approve", "needs_editing", "reject"]);
export type QcAction = z.infer<typeof QcAction>;

export const JobType = z.enum([
  "find_account", "list_reels", "scout_reels", "download_reel", "inspect_and_cut", "revise_clip", "export_hotel",
]);
export type JobType = z.infer<typeof JobType>;

export const RunnerKind = z.enum(["local", "cloud"]);
export type RunnerKind = z.infer<typeof RunnerKind>;

export const JobStatus = z.enum(["queued", "running", "done", "failed"]);
export type JobStatus = z.infer<typeof JobStatus>;

export const RunnerStatus = z.enum(["online", "paused", "offline"]);
export type RunnerStatus = z.infer<typeof RunnerStatus>;

export const ExportTarget = z.enum(["local", "google"]);
export type ExportTarget = z.infer<typeof ExportTarget>;

/** events.kind values. Free text in DB; these are the known ones. */
export const EventKind = z.enum([
  "job_enqueued", "job_started", "job_done", "job_retry", "job_failed",
  "llm_call", "qc_action", "hotel_status", "runner_paused", "runner_resumed", "export_done", "import",
  "clip_created", "slot_unfilled", "reel_replaced", "reels_listed", "reel_downloaded", "hotel_exported",
]);
export type EventKind = z.infer<typeof EventKind>;

export const EventEntity = z.enum(["hotel", "reel", "clip", "job", "runner"]);
export type EventEntity = z.infer<typeof EventEntity>;

/** Which runner executes each job type (fixed). */
export const JOB_RUNNER: Readonly<Record<JobType, RunnerKind>> = {
  find_account: "cloud",
  list_reels: "local",
  scout_reels: "cloud",
  download_reel: "local",
  inspect_and_cut: "cloud",
  revise_clip: "cloud",
  export_hotel: "cloud",
};
