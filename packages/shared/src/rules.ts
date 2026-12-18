// Typed mirror of data/rules.json (kept in sync by test/rules.test.ts). Do not import the JSON at runtime:
// worker/web images do not ship data/.

export const CATEGORY_SLUGS = ["Views", "Unique", "Rooms", "FnB", "Surroundings", "Amenities"] as const;
export type CategorySlug = (typeof CATEGORY_SLUGS)[number];

export interface CategoryDef {
  slug: CategorySlug; // stored in DB, used in file names and agent outputs
  name: string; // human label (data/rules.json)
  quota: number;
  priority: number; // 1 = fill first
}

/** Priority order = array order. */
export const CATEGORIES: readonly CategoryDef[] = [
  { slug: "Views", name: "Views & Vantage Points", quota: 3, priority: 1 },
  { slug: "Unique", name: "Unique Hotel Features & Experiences", quota: 2, priority: 2 },
  { slug: "Rooms", name: "Rooms & Suites", quota: 2, priority: 3 },
  { slug: "FnB", name: "Food & Beverage", quota: 1, priority: 4 },
  { slug: "Surroundings", name: "Property Surroundings & Location", quota: 1, priority: 5 },
  { slug: "Amenities", name: "Hotel Amenities", quota: 1, priority: 6 },
] as const;

export const QUOTA: Readonly<Record<CategorySlug, number>> = Object.fromEntries(
  CATEGORIES.map((c) => [c.slug, c.quota]),
) as Record<CategorySlug, number>;

export const TOTAL_QUOTA = CATEGORIES.reduce((n, c) => n + c.quota, 0); // 10

/** Hotel verdict: go if usable reels >= this, else skip. Pay is per accepted clip, so one good clip is worth sourcing. */
export const GO_THRESHOLD = 1;

export function categoryBySlug(slug: CategorySlug): CategoryDef {
  const c = CATEGORIES.find((x) => x.slug === slug);
  if (!c) throw new Error(`unknown category slug: ${slug}`);
  return c;
}

/**
 * Reject reason codes (used by Scout `rejectReasons` and Inspector/Reviser `issues`). Order = data/rules.json.
 * Source: the client's reviewer guidelines and sourcer guide (Hotels lane), Dec 2026.
 */
export const HARD_REJECTS = [
  { code: "dark", label: "dark or night footage" },
  { code: "grading", label: "heavy filters or colour grading, dull grey colour" },
  { code: "text", label: "on-screen text, captions, offer or price text" },
  { code: "logo", label: "logos, watermarks, creator handles or app buttons (a plain hotel logo at the very end is fine)" },
  { code: "split", label: "stacked or split frames, frame inside a frame" },
  { code: "static", label: "photos, stills or slideshows (not real video)" },
  { code: "faces", label: "talking to camera, narration or voiceover" },
  { code: "landscape", label: "landscape, landscape cropped to vertical, or black bars" },
  { code: "low_quality", label: "below 720p, blurry, soft upscale or screen recorded" },
  { code: "shaky", label: "shaky handheld footage" },
  { code: "timelapse", label: "time-lapse, fast-forward or 360 video" },
  { code: "amateur", label: "amateur phone-grab look, not aspirational" },
  { code: "ad", label: "ads or sponsored posts where a product or person is the subject, not the hotel" },
  { code: "generic", label: "generic or not relevant: could be any hotel, or not a useful shot of it" },
  { code: "party", label: "parties and events as the subject" },
  { code: "transition", label: "flashy or blurred transitions, or more than 5 cuts" },
  { code: "wrong_hotel", label: "wrong hotel (chain account posting another property)" },
] as const;
export const REJECT_CODES = HARD_REJECTS.map((r) => r.code) as unknown as readonly [
  (typeof HARD_REJECTS)[number]["code"],
  ...(typeof HARD_REJECTS)[number]["code"][],
];

export const ALLOWED = [
  "people enjoying the hotel, while the property stays the main subject",
  "hands and arms",
  "staff",
  "golden hour and sunset",
  "a plain hotel logo at the very end",
  "a single steady shot of real video",
] as const;

/** Ticks the client's upload form requires per clip; needed to approve. Codes = submit_checks() in the DB. */
export const SUBMIT_CHECKS = [
  { code: "right_hotel", label: "Right hotel" },
  { code: "ig_handle", label: "IG handle verified" },
  { code: "video_match", label: "Video matches the hotel" },
] as const;
export type SubmitCheck = (typeof SUBMIT_CHECKS)[number]["code"];

/** Reviewer rating scale (0-5). We store 1-5; a 0 is a reject. Aim for 4 and 5. */
export const RATING_SCALE: Readonly<Record<number, string>> = {
  0: "breaks a basic rule",
  1: "meets the basics, quality too low",
  2: "meets the basics, quality too low",
  3: "amateur, may be usable",
  4: "well shot, smooth, good light, shows the property properly",
  5: "4 plus a person enjoying the hotel",
};
/** Lowest rating reviewers aim for. Approving below this asks for confirmation in QC. */
export const TARGET_RATING = 4;

export const OUTPUT_SPEC = {
  aspect: "9:16",
  minRes: "720x1280",
  minWidth: 720,
  minHeight: 1280,
  maxSeconds: 30,
  maxMb: 10,
  maxBytes: 10 * 1024 * 1024,
  audio: false,
  name: "{HotelID}_{Category}_{N}.mp4",
  fps: 30,
  codec: "h264",
} as const;

/** CRF ladder: start at 22, raise until the file is < maxBytes. */
export const CRF_LADDER = [22, 24, 26, 28] as const;

/** ffmpeg output encode args (video filters/inputs are the caller's job). Silent H.264. */
export function ffmpegEncodeArgs(crf: number = CRF_LADDER[0]): string[] {
  return [
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", String(crf),
    "-maxrate", "4000k",
    "-bufsize", "8000k",
    "-pix_fmt", "yuv420p",
    "-movflags", "+faststart",
    "-r", String(OUTPUT_SPEC.fps),
    "-an",
  ];
}
export const FFMPEG_ARGS: readonly string[] = ffmpegEncodeArgs(22);

export const TRIM = {
  straightCutsOnly: true,
  /** max keep segments per clip (data/rules.json trim.max_cuts) */
  maxCuts: 2,
  /** shortest keep segment worth keeping, seconds */
  minSegmentS: 1,
} as const;

/** `{HotelID}_{Category}_{N}.mp4`, e.g. clipFileName("H007", "Views", 2) => "H007_Views_2.mp4" */
export function clipFileName(hotelId: string, category: CategorySlug, n: number): string {
  if (!/^[A-Za-z0-9-]+$/.test(hotelId)) throw new Error(`invalid hotel portal id: ${hotelId}`);
  if (!CATEGORY_SLUGS.includes(category)) throw new Error(`invalid category: ${category}`);
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid clip number: ${n}`);
  return `${hotelId}_${category}_${n}.mp4`;
}

/** Storage buckets and object path conventions (all private). */
export const BUCKETS = { raw: "raw", clips: "clips", frames: "frames" } as const;
export const storagePath = {
  raw: (portalId: string, igCode: string) => `${portalId}/${igCode}.mp4`,
  clip: (portalId: string, category: CategorySlug, slot: number, version: number) =>
    `${portalId}/${clipFileName(portalId, category, slot).replace(/\.mp4$/, "")}_v${version}.mp4`,
  cover: (portalId: string, igCode: string) => `${portalId}/covers/${igCode}.jpg`,
  grid: (portalId: string, name: string) => `${portalId}/grids/${name}.jpg`,
} as const;

/**
 * Deterministic local checks over sampled frames (packages/media-web `localChecks`). Luma is 0..255 (BT.601),
 * frame differences are mean absolute luma differences between consecutive samples on a `sampleWidth`-wide image.
 * Flags are hints for the Inspector; `*Reject*` thresholds are the stricter levels at which a hard reject is certain.
 */
export const LOCAL_CHECKS = {
  /** frames analysed per second of video (all frames are decoded, only these are read back) */
  sampleFps: 5,
  /** analysis image width in px (height follows aspect) */
  sampleWidth: 96,
  /** `dark` flag when mean luma over the reel is below this */
  darkMeanLuma: 50,
  /** hard reject `dark` when mean luma is below this (near-black footage) */
  darkRejectMeanLuma: 25,
  /** `staticShot` flag when the median frame difference is below this (locked-off shot, photo, slideshow) */
  staticMedianDiff: 1.0,
  /** hard reject `static` when 90% of frame differences are below this (frozen frame / photo) */
  staticRejectP90Diff: 0.4,
  /** scene cut: difference at least this ... */
  cutMinDiff: 25,
  /** ... and at least this many times the median difference of the neighbouring samples */
  cutRatio: 4,
  /** neighbours on each side used for the cut median */
  cutWindow: 5,
  /** look for fades within this many seconds of the start / end */
  fadeWindowS: 4,
  /** fade: edge frame luma below this fraction of the reel's typical luma ... */
  fadeLowRatio: 0.35,
  /** ... rising to (or falling from) this fraction, through at least `fadeMinSteps` intermediate samples */
  fadeHighRatio: 0.9,
  fadeMinSteps: 2,
  /** black bars: band (fraction of height/width) at each edge to test */
  barBand: 0.06,
  /** band counts as black when its mean luma is below this and its max luma below `barMaxLuma` */
  barMeanLuma: 16,
  barMaxLuma: 40,
  /** ... the middle of the frame is brighter than this (dark footage is not letterboxed) */
  barCenterMinLuma: 30,
  /** fraction of samples that must show bars */
  barFrameRatio: 0.8,
} as const;
