import { z } from "zod";
import { TRIM } from "../rules";

export const Uuid = z.uuid();
/** Postgres timestamptz as returned by PostgREST, e.g. 2026-12-06T10:00:00.123456+00:00 */
export const Timestamp = z.iso.datetime({ offset: true });
export const PortalId = z.string().regex(/^[A-Za-z0-9-]+$/, "portal id: letters, digits, dash");

/** One keep segment in seconds of the source reel. Straight cut only. */
export const KeepSegment = z
  .object({ start: z.number().min(0), end: z.number().positive() })
  .refine((s) => s.end - s.start >= TRIM.minSegmentS, { message: `segment shorter than ${TRIM.minSegmentS}s` });
export type KeepSegment = z.infer<typeof KeepSegment>;

/** 0..2 keep segments, ascending, non-overlapping. Total length checked against reel duration by `checkCuts`. */
export const Cuts = z
  .array(KeepSegment)
  .max(TRIM.maxCuts)
  .refine((a) => a.every((s, i) => i === 0 || s.start >= a[i - 1]!.end), {
    message: "segments must be ascending and non-overlapping",
  });
export type Cuts = z.infer<typeof Cuts>;
