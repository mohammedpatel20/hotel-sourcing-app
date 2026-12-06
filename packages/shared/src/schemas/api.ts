import { z } from "zod";
import { Timestamp, Uuid } from "./common";
import { Category, JobStatus, JobType, QcAction, QcStatus } from "./enums";
import { ClipRow, HotelRow, JobRow, ReelRow, RunnerRow } from "./tables";

// HTTP contract for apps/web route handlers (docs/API.md). Rows stay snake_case; request bodies/meta are camelCase.

export const ApiError = z.object({
  error: z.object({
    code: z.enum(["bad_request", "unauthorized", "not_found", "conflict", "internal"]),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

// ---- QC ----
export const QcActionInput = z
  .object({
    clipId: Uuid,
    action: QcAction,
    rating: z.number().int().min(1).max(5).optional(),
    remark: z.string().trim().max(1000).optional(),
  })
  .refine((v) => v.action === "approve" || (v.remark !== undefined && v.remark.length > 0), {
    message: "remark is required for needs_editing and reject",
    path: ["remark"],
  });
export type QcActionInput = z.infer<typeof QcActionInput>;

export const QC_ACTION_TO_STATUS = {
  approve: "approved",
  needs_editing: "needs_editing",
  reject: "rejected",
} as const satisfies Record<QcAction, QcStatus>;

export const QcActionResponse = z.object({
  clip: ClipRow,
  enqueuedJobId: Uuid.nullable(), // revise_clip / download_reel / export_hotel job, if any
});
export type QcActionResponse = z.infer<typeof QcActionResponse>;

// ---- Import ----
/** One CSV row (headers as in data/hotels_batch1.csv). hotel_id -> hotels.portal_id. */
export const HotelImportRow = z.object({
  hotel_id: z.string().trim().regex(/^[A-Za-z0-9-]+$/),
  hotel_name: z.string().trim().min(1),
  city: z.string().trim().optional().transform((v) => v || null),
  country: z.string().trim().optional().transform((v) => v || null),
  ig_hint: z.string().trim().optional().transform((v) => v || null),
});
export type HotelImportRow = z.input<typeof HotelImportRow>;
export type HotelImportRowParsed = z.output<typeof HotelImportRow>;

export const ImportRequest = z.union([
  z.object({ csv: z.string().min(1), start: z.boolean().default(true) }),
  z.object({ rows: z.array(HotelImportRow).min(1), start: z.boolean().default(true) }),
]);
export type ImportRequest = z.input<typeof ImportRequest>;

export const ImportResponse = z.object({
  inserted: z.number().int(),
  skipped: z.array(z.object({ portalId: z.string(), reason: z.enum(["duplicate"]) })),
  errors: z.array(z.object({ row: z.number().int(), message: z.string() })), // row = 1-based data row
  hotelIds: z.array(Uuid), // inserted hotels; find_account enqueued for each when start=true
});
export type ImportResponse = z.infer<typeof ImportResponse>;

// ---- Hotels ----
export const ClipCounts = z.object({
  pending: z.number().int(),
  approved: z.number().int(),
  needs_editing: z.number().int(),
  rejected: z.number().int(),
});
export const HotelListItem = HotelRow.extend({
  counts: z.object({
    reels: z.number().int(),
    picked: z.number().int(),
    clips: ClipCounts, // current versions only (clips_current)
    activeJobs: z.number().int(), // queued + running
    failedJobs: z.number().int(),
  }),
});
export type HotelListItem = z.infer<typeof HotelListItem>;

export const HotelListQuery = z.object({
  status: z.string().optional(), // comma separated HotelStatus values
  q: z.string().optional(), // name / portal id search
});
export const HotelListResponse = z.object({ hotels: z.array(HotelListItem) });
export type HotelListResponse = z.infer<typeof HotelListResponse>;

/** Clip plus a short-lived signed URL for playback (null if no file yet). */
export const ClipWithUrl = ClipRow.extend({ url: z.string().nullable(), fileName: z.string() });
export type ClipWithUrl = z.infer<typeof ClipWithUrl>;

export const CategoryGroup = z.object({
  category: Category,
  quota: z.number().int(),
  clips: z.array(ClipWithUrl), // current version per slot, ordered by slot
  history: z.array(ClipRow), // older versions, newest first
});
export const HotelDetailResponse = z.object({
  hotel: HotelRow,
  reels: z.array(ReelRow), // ordered by scout_category, pick_rank
  categories: z.array(CategoryGroup), // CATEGORIES priority order, all 6 always present
  jobs: z.array(JobRow), // latest 50 for this hotel
});
export type HotelDetailResponse = z.infer<typeof HotelDetailResponse>;

// ---- Review queue ----
export const ReviewQueueItem = ClipWithUrl.extend({
  hotel: HotelRow.pick({ id: true, portal_id: true, name: true, city: true }),
  reel: ReelRow.pick({ id: true, ig_code: true, ig_url: true, duration_s: true }),
});
export type ReviewQueueItem = z.infer<typeof ReviewQueueItem>;
export const ReviewQueueQuery = z.object({
  hotelId: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const ReviewQueueResponse = z.object({ clips: z.array(ReviewQueueItem), total: z.number().int() });
export type ReviewQueueResponse = z.infer<typeof ReviewQueueResponse>;

// ---- Jobs / runners ----
export const JobsListQuery = z.object({
  status: JobStatus.optional(),
  type: JobType.optional(),
  hotelId: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export const JobsListResponse = z.object({
  jobs: z.array(JobRow), // newest first
  counts: z.record(JobStatus, z.number().int()),
});
export type JobsListResponse = z.infer<typeof JobsListResponse>;
export const JobRetryResponse = z.object({ job: JobRow });
export type JobRetryResponse = z.infer<typeof JobRetryResponse>;

export const RunnersResponse = z.object({ runners: z.array(RunnerRow) });
export type RunnersResponse = z.infer<typeof RunnersResponse>;

// ---- Signed URL ----
export const SignedUrlResponse = z.object({ url: z.string(), expiresAt: Timestamp });
export type SignedUrlResponse = z.infer<typeof SignedUrlResponse>;
