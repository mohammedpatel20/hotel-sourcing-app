import { z } from "zod";
import { Cuts, PortalId, Timestamp, Uuid } from "./common";
import {
  AccountType, Category, EventEntity, HotelStatus, JobStatus, JobType, QcStatus, RunnerKind, RunnerStatus, Verdict,
} from "./enums";

// Row schemas: snake_case, exactly the columns in supabase/migrations (see also db-types.ts, generated).
// numeric/bigint columns arrive from PostgREST as JSON numbers.

export const HotelRow = z.object({
  id: Uuid,
  portal_id: PortalId,
  name: z.string().min(1),
  city: z.string().nullable(),
  country: z.string().nullable(),
  ig_hint: z.string().nullable(),
  ig_handle: z.string().nullable(),
  ig_account_type: AccountType.nullable(),
  coverage: z.number().min(0).max(1).nullable(),
  verdict: Verdict.nullable(),
  status: HotelStatus,
  notes: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type HotelRow = z.infer<typeof HotelRow>;

export const ReelRow = z.object({
  id: Uuid,
  hotel_id: Uuid,
  ig_code: z.string().min(1),
  ig_url: z.url(),
  cover_url: z.string().nullable(),
  cover_path: z.string().nullable(),
  caption: z.string().nullable(),
  duration_s: z.number().nonnegative().nullable(),
  taken_at: Timestamp.nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  scout_category: Category.nullable(),
  scout_rejects: z.array(z.string()),
  scout_score: z.number().min(0).max(1).nullable(),
  scouted_at: Timestamp.nullable(),
  picked: z.boolean(),
  pick_rank: z.number().int().nullable(),
  raw_path: z.string().nullable(),
  downloaded_at: Timestamp.nullable(),
  discarded: z.boolean(),
  discard_reason: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type ReelRow = z.infer<typeof ReelRow>;

export const ClipRow = z.object({
  id: Uuid,
  hotel_id: Uuid,
  reel_id: Uuid,
  category: Category,
  slot: z.number().int().min(1),
  version: z.number().int().min(1),
  cuts: Cuts,
  issues: z.array(z.string()),
  storage_path: z.string().nullable(),
  drive_url: z.string().nullable(),
  duration_s: z.number().nonnegative().nullable(),
  size_bytes: z.number().int().nonnegative().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  crf: z.number().int().nullable(),
  qc_status: QcStatus,
  rating: z.number().int().min(1).max(5).nullable(),
  remark: z.string().nullable(),
  reviewed_at: Timestamp.nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type ClipRow = z.infer<typeof ClipRow>;

export const JobRow = z.object({
  id: Uuid,
  type: JobType,
  runner: RunnerKind,
  payload: z.record(z.string(), z.unknown()), // validate with JobPayloadByType[type] / parseJob()
  hotel_id: Uuid.nullable(),
  status: JobStatus,
  attempts: z.number().int().nonnegative(),
  max_attempts: z.number().int().positive(),
  not_before: Timestamp,
  locked_by: z.string().nullable(),
  error: z.string().nullable(),
  dedupe_key: z.string().nullable(),
  created_at: Timestamp,
  started_at: Timestamp.nullable(),
  finished_at: Timestamp.nullable(),
  heartbeat_at: Timestamp.nullable().optional(), // migration 000005
  updated_at: Timestamp,
});
export type JobRow = z.infer<typeof JobRow>;

export const RunnerRow = z.object({
  id: z.string().min(1),
  kind: RunnerKind,
  status: RunnerStatus,
  paused_until: Timestamp.nullable(),
  pause_reason: z.string().nullable(),
  last_seen: Timestamp,
  requests_today: z.number().int().nonnegative(),
  budget_date: z.iso.date(),
  daily_budget: z.number().int().nonnegative().optional(), // migration 000006 (default 300)
  created_at: Timestamp,
});
export type RunnerRow = z.infer<typeof RunnerRow>;

export const EventRow = z.object({
  id: z.number().int(),
  entity: EventEntity.or(z.string()),
  entity_id: z.string(),
  hotel_id: Uuid.nullable(),
  kind: z.string(), // see EventKind for known values
  data: z.record(z.string(), z.unknown()),
  created_at: Timestamp,
});
export type EventRow = z.infer<typeof EventRow>;

/** data payload of an `llm_call` event (written by the AIE LLM client). */
export const LlmCallEventData = z.object({
  agent: z.enum(["finder", "scout", "inspector", "reviser"]),
  model: z.string(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative(),
  durationMs: z.number().nonnegative(),
  jobId: Uuid.optional(),
  replay: z.boolean().optional(),
});
export type LlmCallEventData = z.infer<typeof LlmCallEventData>;
