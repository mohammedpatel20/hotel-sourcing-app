import { z } from "zod";
import { OUTPUT_SPEC, TRIM } from "../rules";
import { Cuts, type KeepSegment } from "./common";
import { AccountType, Category, RejectCode, Verdict } from "./enums";

// Runtime agent I/O (DEV_PLAN 3.1). Outputs are strict JSON validated with these schemas; prompts in src/prompts/*.md.
// Inputs are what the worker puts in the user message (text part); images go as one contact-sheet grid.

// ---- Finder (small model) ----
export const FinderInput = z.object({
  hotelName: z.string(),
  city: z.string().nullable(),
  country: z.string().nullable(),
  igHint: z.string().nullable(), // from import / portal
  candidates: z
    .array(z.object({ handle: z.string(), fullName: z.string().optional(), bio: z.string().optional(), followers: z.number().optional() }))
    .default([]),
});
export type FinderInput = z.infer<typeof FinderInput>;

export const FinderOutput = z
  .strictObject({
    handle: z.string().regex(/^[A-Za-z0-9._]{1,30}$/).nullable(), // without "@"
    accountType: AccountType,
    confidence: z.number().min(0).max(1),
    evidence: z.string().max(300),
  })
  .refine((o) => (o.accountType === "none") === (o.handle === null), {
    message: "handle must be null iff accountType is none",
  });
export type FinderOutput = z.infer<typeof FinderOutput>;

// ---- Scout (vision) ----
export const ScoutInput = z.object({
  hotelName: z.string(),
  city: z.string().nullable(),
  handle: z.string(),
  accountType: AccountType,
  // grid tiles in reading order, labelled 1..n on the image
  reels: z.array(z.object({ tile: z.number().int().min(1), code: z.string(), caption: z.string().nullable(), durationS: z.number().nullable() })),
});
export type ScoutInput = z.infer<typeof ScoutInput>;

export const ScoutReel = z.strictObject({
  code: z.string().min(1),
  category: Category.nullable(), // null = unusable
  rejectReasons: z.array(RejectCode),
  score: z.number().min(0).max(1), // quality/fit, used to rank within a category
});
export type ScoutReel = z.infer<typeof ScoutReel>;

export const ScoutOutput = z.strictObject({
  reels: z.array(ScoutReel),
  coverage: z.number().min(0).max(1), // model estimate; quota.ts recomputes the stored value
  verdict: Verdict.exclude(["not_found"]), // model estimate; code decides with GO_THRESHOLD
});
export type ScoutOutput = z.infer<typeof ScoutOutput>;

// ---- Clip Inspector (vision) ----
export const InspectorInput = z.object({
  category: Category, // category Scout assigned
  durationS: z.number().positive(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  frameTimesS: z.array(z.number().nonnegative()), // timestamps of contact-sheet tiles, also labelled on the image
});
export type InspectorInput = z.infer<typeof InspectorInput>;

export const InspectorOutput = z
  .strictObject({
    keep: z.boolean(),
    category: Category.nullable(),
    cuts: Cuts, // keep segments, max 2, straight cuts; [] when keep=false
    issues: z.array(RejectCode),
  })
  .refine((o) => (o.keep ? o.cuts.length >= 1 && o.category !== null : o.cuts.length === 0), {
    message: "keep=true needs 1..2 cuts and a category; keep=false needs cuts=[]",
  });
export type InspectorOutput = z.infer<typeof InspectorOutput>;

// ---- Reviser (vision) ----
export const ReviserInput = z.object({
  remark: z.string().min(1),
  category: Category,
  durationS: z.number().positive(),
  previous: z.object({ cuts: Cuts, issues: z.array(z.string()) }),
  frameTimesS: z.array(z.number().nonnegative()),
});
export type ReviserInput = z.infer<typeof ReviserInput>;

export const ReviserOutput = z
  .strictObject({
    replace: z.boolean(), // true = cannot fix by trimming; pick next reel
    cuts: Cuts, // new keep segments; [] when replace=true
    issues: z.array(RejectCode),
  })
  .refine((o) => (o.replace ? o.cuts.length === 0 : o.cuts.length >= 1), {
    message: "replace=false needs 1..2 cuts; replace=true needs cuts=[]",
  });
export type ReviserOutput = z.infer<typeof ReviserOutput>;

/** Deterministic check of keep segments against the reel. Returns problems ([] = ok). */
export function checkCuts(cuts: KeepSegment[], durationS: number): string[] {
  const problems: string[] = [];
  if (cuts.length === 0) problems.push("no segments");
  if (cuts.length > TRIM.maxCuts) problems.push(`more than ${TRIM.maxCuts} segments`);
  for (const s of cuts) if (s.end > durationS + 0.05) problems.push(`segment ends after reel (${s.end} > ${durationS})`);
  const total = cuts.reduce((n, s) => n + (s.end - s.start), 0);
  if (total >= OUTPUT_SPEC.maxSeconds) problems.push(`total ${total.toFixed(2)}s >= ${OUTPUT_SPEC.maxSeconds}s`);
  return problems;
}
