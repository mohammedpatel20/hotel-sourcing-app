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

/** Hotel verdict: go if usable reels >= this, else skip. */
export const GO_THRESHOLD = 5;

export function categoryBySlug(slug: CategorySlug): CategoryDef {
  const c = CATEGORIES.find((x) => x.slug === slug);
  if (!c) throw new Error(`unknown category slug: ${slug}`);
  return c;
}

/** Reject reason codes (used by Scout `rejectReasons` and Inspector/Reviser `issues`). Order = data/rules.json. */
export const HARD_REJECTS = [
  { code: "dark", label: "dark or night footage" },
  { code: "grading", label: "heavy colour grading" },
  { code: "text", label: "on-screen text" },
  { code: "logo", label: "logo intro/outro or end card" },
  { code: "split", label: "stacked or split frames" },
  { code: "static", label: "single static shot or photo slideshow" },
  { code: "faces", label: "faces to camera / talking heads" },
  { code: "swimwear", label: "swimwear" },
  { code: "landscape", label: "landscape or black bars" },
  { code: "low_quality", label: "below 720p, blurry, screen recorded" },
  { code: "ad", label: "brand ads or collabs" },
  { code: "generic", label: "generic clip that could be any hotel" },
  { code: "party", label: "parties and events" },
  { code: "transition", label: "fades or transitions" },
  { code: "wrong_hotel", label: "wrong hotel (chain account posting another property)" },
] as const;
export const REJECT_CODES = HARD_REJECTS.map((r) => r.code) as unknown as readonly [
  (typeof HARD_REJECTS)[number]["code"],
  ...(typeof HARD_REJECTS)[number]["code"][],
];

export const ALLOWED = [
  "guests from behind or far away",
  "hands and arms",
  "staff out of focus",
  "golden hour",
] as const;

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
