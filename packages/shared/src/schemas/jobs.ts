import { z } from "zod";
import { PortalId, Uuid } from "./common";
import { Category, ExportTarget, JOB_RUNNER, type JobType } from "./enums";

// Job payloads (jobs.payload, camelCase). Every payload carries hotelId: enqueue_job copies it to jobs.hotel_id.

/** Instagram handle / reel shortcode: no "/" or ".." traversal into paths or URLs; handles cannot start with "-"/"."; shortcodes may start with "-" (only used inside URLs/after a prefix) (REV Gate 2). */
export const IgHandle = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/, "invalid instagram handle");
export const IgCode = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "invalid instagram reel code");

export const FindAccountPayload = z.object({ hotelId: Uuid });
export const ListReelsPayload = z.object({
  hotelId: Uuid,
  handle: IgHandle,
  limit: z.number().int().min(1).max(100).default(60),
});
export const ScoutReelsPayload = z.object({ hotelId: Uuid });
export const DownloadReelPayload = z.object({
  hotelId: Uuid,
  reelId: Uuid,
  igCode: IgCode,
  category: Category,
  slot: z.number().int().min(1),
  version: z.number().int().min(1).default(1), // >1 when replacing a rejected clip in the same slot
});
export const InspectAndCutPayload = z.object({
  hotelId: Uuid,
  reelId: Uuid,
  category: Category,
  slot: z.number().int().min(1),
  version: z.number().int().min(1).default(1),
});
export const ReviseClipPayload = z.object({
  hotelId: Uuid,
  clipId: Uuid, // the clip marked needs_editing; new row gets version + 1, same reel
  remark: z.string().min(1),
});
export const ExportHotelPayload = z.object({
  hotelId: Uuid,
  portalId: PortalId.optional(),
  target: ExportTarget.optional(), // default from EXPORT_TARGET env
});

export const JobPayloadByType = {
  find_account: FindAccountPayload,
  list_reels: ListReelsPayload,
  scout_reels: ScoutReelsPayload,
  download_reel: DownloadReelPayload,
  inspect_and_cut: InspectAndCutPayload,
  revise_clip: ReviseClipPayload,
  export_hotel: ExportHotelPayload,
} as const satisfies Record<JobType, z.ZodType>;

export type JobPayloadMap = { [K in JobType]: z.infer<(typeof JobPayloadByType)[K]> };
export type FindAccountPayload = JobPayloadMap["find_account"];
export type ListReelsPayload = JobPayloadMap["list_reels"];
export type ScoutReelsPayload = JobPayloadMap["scout_reels"];
export type DownloadReelPayload = JobPayloadMap["download_reel"];
export type InspectAndCutPayload = JobPayloadMap["inspect_and_cut"];
export type ReviseClipPayload = JobPayloadMap["revise_clip"];
export type ExportHotelPayload = JobPayloadMap["export_hotel"];

/** Discriminated union on `type`: { type, payload }. Use to validate a claimed job. */
export const JobSpec = z.discriminatedUnion("type", [
  z.object({ type: z.literal("find_account"), payload: FindAccountPayload }),
  z.object({ type: z.literal("list_reels"), payload: ListReelsPayload }),
  z.object({ type: z.literal("scout_reels"), payload: ScoutReelsPayload }),
  z.object({ type: z.literal("download_reel"), payload: DownloadReelPayload }),
  z.object({ type: z.literal("inspect_and_cut"), payload: InspectAndCutPayload }),
  z.object({ type: z.literal("revise_clip"), payload: ReviseClipPayload }),
  z.object({ type: z.literal("export_hotel"), payload: ExportHotelPayload }),
]);
export type JobSpec = z.infer<typeof JobSpec>;

/** Validate a job row's (type, payload). Throws ZodError on bad payload. */
export function parseJob(row: { type: string; payload: unknown }): JobSpec {
  return JobSpec.parse({ type: row.type, payload: row.payload });
}

/**
 * Canonical dedupe keys for enqueue_job (idempotent enqueue). Re-running a failed job = retry_job, not a new enqueue.
 * export_hotel has none by default (re-export allowed); pass your own if needed.
 */
export function jobDedupeKey(spec: JobSpec): string | null {
  switch (spec.type) {
    case "find_account":
    case "list_reels":
    case "scout_reels":
      return `${spec.type}:${spec.payload.hotelId}`;
    case "download_reel":
      return `download_reel:${spec.payload.reelId}`;
    case "inspect_and_cut":
      return `inspect_and_cut:${spec.payload.reelId}:${spec.payload.slot}:${spec.payload.version}`;
    case "revise_clip":
      return `revise_clip:${spec.payload.clipId}`;
    case "export_hotel":
      return null;
  }
}

/** Arguments for supabase.rpc("enqueue_job", enqueueArgs(spec)). Runner is fixed per type (JOB_RUNNER). */
export function enqueueArgs(spec: JobSpec, opts: { dedupeKey?: string | null; notBefore?: string } = {}) {
  const parsed = JobSpec.parse(spec);
  return {
    p_type: parsed.type,
    p_runner: JOB_RUNNER[parsed.type],
    p_payload: parsed.payload,
    p_dedupe_key: opts.dedupeKey === undefined ? jobDedupeKey(parsed) : opts.dedupeKey,
    ...(opts.notBefore ? { p_not_before: opts.notBefore } : {}),
  };
}
