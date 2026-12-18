// CONTRACT (frozen after W0; change = ADR + ORC approval).
// Messages between the web app (brain) and the Chrome extension (media engine).
// Transport: chrome.runtime.sendMessage(EXT_ID, BridgeRequest) from the web app origin (externally_connectable).
// The extension MUST check sender.origin against its allow-list and BridgeRequest.parse() every message.
// Binary data crosses as base64 strings (external messaging is JSON). Raw reels never cross.
import { z } from "zod";

export const PROTOCOL_VERSION = 1;

const Id = z.uuid();
const Handle = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/);
const Code = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
/** Safe file name inside the chosen folder (no separators, no traversal). */
export const LocalName = z.string().regex(/^[A-Za-z0-9 ._()&'+,-]{1,180}$/).refine((s) => !s.includes(".."), "no ..");
const B64 = z.string().max(20_000_000);

// ---------- shared shapes ----------
export const IgCandidate = z.object({
  username: Handle,
  fullName: z.string().nullable(),
  isVerified: z.boolean(),
  followers: z.number().int().nullable(),
  bio: z.string().nullable(),
  externalUrl: z.string().nullable(),
  isPrivate: z.boolean(),
});
export type IgCandidate = z.infer<typeof IgCandidate>;

export const IgReel = z.object({
  code: Code,
  url: z.string(),
  coverUrl: z.string().nullable(),
  caption: z.string().nullable(),
  durationS: z.number().nullable(),
  takenAt: z.string().nullable(), // ISO
  views: z.number().int().nullable(),
});
export type IgReel = z.infer<typeof IgReel>;

export const Segment = z.object({ startS: z.number().min(0), endS: z.number().positive() });
export type Segment = z.infer<typeof Segment>;

/** Deterministic checks computed by packages/media-web. Thresholds live in packages/shared rules.ts (LOCAL_CHECKS). */
export const LocalChecks = z.object({
  width: z.number().int(),
  height: z.number().int(),
  durationS: z.number(),
  fps: z.number().nullable(),
  portrait: z.boolean(),
  blackBars: z.boolean(),
  meanLuma: z.number(), // 0..255 over sampled frames
  dark: z.boolean(),
  staticShot: z.boolean(), // very low frame difference over the reel
  fadeAtStartS: z.number().nullable(), // end of a fade-in, if detected
  fadeAtEndS: z.number().nullable(), // start of a fade-out, if detected
  sceneCutsS: z.array(z.number()), // hard cut timestamps
  hardRejects: z.array(z.string()), // reject codes from rules.ts the checks are certain about (e.g. "landscape", "low_quality", "dark", "static")
});
export type LocalChecks = z.infer<typeof LocalChecks>;

export const SheetImage = z.object({
  jpegB64: B64,
  width: z.number().int(),
  height: z.number().int(),
  /** tile index -> what it shows (reel code for cover sheets, timestamp for frame sheets) */
  tiles: z.array(z.object({ index: z.number().int(), code: Code.optional(), tS: z.number().optional() })),
});
export type SheetImage = z.infer<typeof SheetImage>;

export const SpecResult = z.object({ pass: z.boolean(), failures: z.array(z.string()) });

// ---------- requests ----------
export const BridgeRequest = z.discriminatedUnion("kind", [
  /** Handshake. Web app calls on load and every 30 s. */
  z.object({ kind: z.literal("hello"), appVersion: z.string() }),
  /** Opens the extension settings page (folder picker must run in an extension page). */
  z.object({ kind: z.literal("openSettings") }),
  /** Brings the extension's Instagram tab to the front, on the login page when logged out. */
  z.object({ kind: z.literal("ig.showTab") }),
  z.object({ kind: z.literal("ig.search"), query: z.string().min(1).max(120) }),
  /** Google the hotel, open its official website, read the Instagram links on it (header/footer). Needs the optional
   *  "read websites" permission granted in the extension panel, else NO_PERMISSION. */
  z.object({ kind: z.literal("web.findInstagram"), hotelName: z.string().min(1).max(200), city: z.string().max(100).nullable(), country: z.string().max(100).nullable() }),
  z.object({ kind: z.literal("ig.profile"), username: Handle }),
  z.object({ kind: z.literal("ig.listReels"), username: Handle, limit: z.number().int().min(1).max(100) }),
  /** Fetch covers (from IG CDN, in the extension) and build a contact sheet (256 px tiles, max 20 per sheet). */
  z.object({ kind: z.literal("ig.coverSheet"), reels: z.array(z.object({ code: Code, coverUrl: z.string() })).min(1).max(20) }),
  /** Download the best mp4 of a reel to raw/{hotelId}/{code}.mp4 in the chosen folder. Idempotent. */
  z.object({ kind: z.literal("reel.download"), hotelId: Id, code: Code }),
  /** Local checks + frame contact sheet (10/30/50/70/90% + scene cuts, 384 px tiles) of a downloaded reel. */
  z.object({ kind: z.literal("reel.inspect"), hotelId: Id, code: Code }),
  /** Cut + encode a clip from a downloaded reel to clips/{hotelId}/{clipId}_v{version}.mp4. Max 2 cuts = max 3 segments. */
  z.object({
    kind: z.literal("clip.cut"),
    hotelId: Id, code: Code, clipId: Id, version: z.number().int().min(1),
    segments: z.array(Segment).min(1).max(3),
  }),
  /** Read a clip for playback: returns one chunk; web app loops offset until done. chunk <= 2 MB. */
  z.object({ kind: z.literal("clip.read"), hotelId: Id, localName: LocalName, offset: z.number().int().min(0), length: z.number().int().min(1).max(2_097_152) }),
  /** Copy approved clips into export/{folderName}/ with final names, write submission.csv. Overwrites same names. */
  z.object({
    kind: z.literal("hotel.export"),
    hotelId: Id,
    folderName: LocalName, // "{PortalID} - {HotelName}" (sanitised by the web app)
    files: z.array(z.object({ from: LocalName, to: LocalName })).min(1).max(40),
    csv: z.string().max(200_000),
  }),
  /** Delete raw/{hotelId}/ (after export). */
  z.object({ kind: z.literal("hotel.cleanupRaw"), hotelId: Id }),
  /** Read the Client Portal hotel list from the open portal tab. */
  z.object({ kind: z.literal("portal.import") }),
]);
export type BridgeRequest = z.infer<typeof BridgeRequest>;
export type BridgeKind = BridgeRequest["kind"];

// ---------- responses ----------
export const BridgeErrorCode = z.enum([
  "BAD_REQUEST",
  "FORBIDDEN_ORIGIN",
  "NO_FOLDER", // no folder chosen or permission lost -> web app shows "Open extension settings"
  "IG_NO_TAB", // could not open/find an Instagram tab
  "IG_LOGGED_OUT",
  "IG_CHALLENGE", // checkpoint/captcha -> breaker (pause IG jobs 3 h)
  "IG_RATE_LIMITED", // 429 / "try again later" -> breaker
  "IG_NOT_FOUND", // account/reel missing or private (not retryable)
  "PARSE_FAILED", // IG page shape changed
  "NOT_DOWNLOADED", // reel.inspect / clip.cut before reel.download (or raw was cleaned)
  "MEDIA_UNSUPPORTED", // WebCodecs config unsupported on this machine
  "SPEC_FAILED", // encode finished but spec check failed after all bitrate steps
  "PORTAL_NO_TAB",
  "NO_PERMISSION", // an optional Chrome permission the user has not granted (extension panel)
  "INTERNAL",
]);
export type BridgeErrorCode = z.infer<typeof BridgeErrorCode>;

export const BridgeError = z.object({ code: BridgeErrorCode, message: z.string(), retryable: z.boolean(), retryAfterS: z.number().optional() });
export type BridgeError = z.infer<typeof BridgeError>;

export const ResultByKind = {
  hello: z.object({
    extVersion: z.string(),
    protocol: z.number().int(),
    folderReady: z.boolean(),
    folderName: z.string().nullable(),
    igLoggedIn: z.boolean().nullable(), // null = unknown (no IG tab checked yet)
    webcodecsH264: z.boolean(),
    /** optional "read websites" permission granted (hotel website lookup) */
    webAccess: z.boolean().optional(),
  }),
  openSettings: z.object({ opened: z.boolean() }),
  "ig.showTab": z.object({ opened: z.boolean() }),
  "ig.search": z.object({ candidates: z.array(IgCandidate) }),
  "web.findInstagram": z.object({
    /** the hotel website that was read (null = none found) */
    website: z.string().nullable(),
    /** Instagram handles linked from that website, page order */
    fromWebsite: z.array(Handle),
    /** Instagram handles shown in Google's results (weaker evidence) */
    fromGoogle: z.array(Handle),
    /** what happened, for logs and the UI */
    detail: z.string().max(500),
  }),
  "ig.profile": z.object({ profile: IgCandidate.extend({ reelCount: z.number().int().nullable(), recentCaptions: z.array(z.string()) }) }),
  "ig.listReels": z.object({ reels: z.array(IgReel) }),
  "ig.coverSheet": z.object({ sheet: SheetImage, missing: z.array(Code) }),
  "reel.download": z.object({ localName: LocalName, sizeBytes: z.number().int(), width: z.number().int(), height: z.number().int(), durationS: z.number(), alreadyPresent: z.boolean() }),
  "reel.inspect": z.object({ checks: LocalChecks, sheet: SheetImage }),
  "clip.cut": z.object({
    localName: LocalName, sizeBytes: z.number().int(), width: z.number().int(), height: z.number().int(),
    durationS: z.number(), sha256: z.string(), posterJpegB64: B64, spec: SpecResult, bitrateKbps: z.number(),
  }),
  "clip.read": z.object({ b64: B64, totalBytes: z.number().int(), done: z.boolean() }),
  "hotel.export": z.object({ folder: z.string(), written: z.array(LocalName) }),
  "hotel.cleanupRaw": z.object({ deletedFiles: z.number().int() }),
  "portal.import": z.object({ rows: z.array(z.object({ portalId: z.string(), name: z.string(), city: z.string().nullable(), country: z.string().nullable(), igHint: z.string().nullable() })) }),
} as const satisfies Record<BridgeKind, z.ZodType>;

export type BridgeResult<K extends BridgeKind> = z.infer<(typeof ResultByKind)[K]>;
export type BridgeResponse<K extends BridgeKind> = { ok: true; result: BridgeResult<K> } | { ok: false; error: BridgeError };

/** Validate a response for a given request kind (web app side). */
export function parseResponse<K extends BridgeKind>(kind: K, raw: unknown): BridgeResponse<K> {
  const r = raw as { ok?: unknown };
  if (r && r.ok === false) return { ok: false, error: BridgeError.parse((raw as { error: unknown }).error) };
  const parsed = z.object({ ok: z.literal(true), result: ResultByKind[kind] }).parse(raw);
  return parsed as BridgeResponse<K>;
}

/** Path layout inside the chosen folder (extension side). */
export const paths = {
  raw: (hotelId: string, code: string) => ["raw", hotelId, `${code}.mp4`] as const,
  clip: (hotelId: string, clipId: string, version: number) => ["clips", hotelId, `${clipId}_v${version}.mp4`] as const,
  exportDir: (folderName: string) => ["export", folderName] as const,
};

/** Timeouts the web app should use per kind (ms). */
export const TIMEOUT_MS: Record<BridgeKind, number> = {
  hello: 5_000, openSettings: 5_000, "ig.showTab": 60_000,
  "ig.search": 150_000, "web.findInstagram": 120_000, "ig.profile": 120_000, "ig.listReels": 240_000, "ig.coverSheet": 120_000,
  "reel.download": 240_000, "reel.inspect": 120_000, "clip.cut": 300_000, "clip.read": 30_000,
  "hotel.export": 120_000, "hotel.cleanupRaw": 30_000, "portal.import": 60_000,
};
