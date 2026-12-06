import { CATEGORIES, clipFileName, storagePath, type CategorySlug } from "@hsa/shared/rules";
import {
  ClipRow, HotelRow, JobRow, ReelRow, RunnerRow,
  type QcStatus,
} from "@hsa/shared/schemas";
import type { z } from "zod";

/** In-memory fixture DB for MSW (module state lives for the browser session). All rows are parsed with the shared schemas. */

const uuid = (kind: number, n: number) => `00000000-0000-4000-8000-${String(kind * 1000 + n).padStart(12, "0")}`;
const iso = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
export const VIDEO_URL = "/mock/sample.webm";

type Hotel = z.infer<typeof HotelRow>;
type Clip = z.infer<typeof ClipRow>;
type Reel = z.infer<typeof ReelRow>;
type Job = z.infer<typeof JobRow>;

const hotelSeed: Array<Partial<Hotel> & Pick<Hotel, "portal_id" | "name">> = [
  { portal_id: "H007", name: "Azure Bay Resort", city: "Lisbon", country: "Portugal", ig_handle: "azurebayresort", ig_account_type: "hotel", verdict: "go", coverage: 0.9, status: "reviewing" },
  { portal_id: "H008", name: "Casa del Sol", city: "Madrid", country: "Spain", ig_handle: "casadelsolmadrid", ig_account_type: "hotel", verdict: "go", coverage: 0.7, status: "sourcing" },
  { portal_id: "H009", name: "Nordlys Lodge", city: "Tromso", country: "Norway", ig_hint: "@nordlyslodge", status: "listing" },
];

export const hotels: Hotel[] = hotelSeed.map((h, i) =>
  HotelRow.parse({
    id: uuid(1, i + 1), city: null, country: null, ig_hint: null, ig_handle: null, ig_account_type: null,
    coverage: null, verdict: null, notes: null, created_at: iso(600 - i), updated_at: iso(5), ...h,
  }),
);

export const reels: Reel[] = [];
export const clips: Clip[] = [];
export const history: Clip[] = [];

let reelN = 0;
let clipN = 0;
function addClip(hotelIdx: number, category: CategorySlug, slot: number, qc: QcStatus, opts: { version?: number; rating?: number; remark?: string; issues?: string[] } = {}) {
  const hotel = hotels[hotelIdx]!;
  const version = opts.version ?? 1;
  const reel = ReelRow.parse({
    id: uuid(2, ++reelN), hotel_id: hotel.id, ig_code: `C${hotel.portal_id}${String(reelN).padStart(3, "0")}`,
    ig_url: `https://www.instagram.com/reel/C${hotel.portal_id}${String(reelN).padStart(3, "0")}/`,
    cover_url: null, cover_path: null, caption: null, duration_s: 14 + (reelN % 9), taken_at: iso(60 * 24 * (reelN + 3)),
    width: 1080, height: 1920, scout_category: category, scout_rejects: [], scout_score: 0.8, scouted_at: iso(300),
    picked: true, pick_rank: slot, raw_path: storagePath.raw(hotel.portal_id, `C${reelN}`), downloaded_at: iso(200),
    discarded: false, discard_reason: null, created_at: iso(400), updated_at: iso(200),
  });
  reels.push(reel);
  const base = {
    id: uuid(3, ++clipN), hotel_id: hotel.id, reel_id: reel.id, category, slot, version,
    cuts: [{ start: 0, end: 11 }], issues: opts.issues ?? [],
    storage_path: storagePath.clip(hotel.portal_id, category, slot, version), drive_url: null,
    duration_s: 11, size_bytes: 4_200_000, width: 720, height: 1280, crf: 22,
    qc_status: qc, rating: opts.rating ?? null, remark: opts.remark ?? null,
    reviewed_at: qc === "pending" ? null : iso(30), created_at: iso(180 - clipN), updated_at: iso(30),
  };
  const clip = ClipRow.parse(base);
  clips.push(clip);
  if (version > 1) {
    history.push(ClipRow.parse({ ...base, id: uuid(3, 500 + clipN), version: version - 1, qc_status: "needs_editing", remark: "Cut the logo end card", rating: 2 }));
  }
}

// H007: full set of 10 (mixed states)
addClip(0, "Views", 1, "pending");
addClip(0, "Views", 2, "pending");
addClip(0, "Views", 3, "approved", { rating: 5 });
addClip(0, "Unique", 1, "pending", { issues: ["text"] });
addClip(0, "Unique", 2, "needs_editing", { rating: 3, remark: "Trim the first 2 s" });
addClip(0, "Rooms", 1, "pending", { version: 2 });
addClip(0, "Rooms", 2, "pending");
addClip(0, "FnB", 1, "approved", { rating: 4 });
addClip(0, "Surroundings", 1, "pending");
addClip(0, "Amenities", 1, "rejected", { rating: 1, remark: "Faces to camera" });
// H008: partial
addClip(1, "Views", 1, "pending");
addClip(1, "Unique", 1, "pending");
addClip(1, "FnB", 1, "pending");

export const jobs: Job[] = [];
let jobN = 0;
export function addJob(p: Partial<Job> & Pick<Job, "type" | "status">): Job {
  const runner = p.runner ?? (p.type === "list_reels" || p.type === "download_reel" ? "local" : "cloud");
  const job = JobRow.parse({
    id: uuid(4, ++jobN), runner, payload: {}, hotel_id: null, attempts: p.status === "queued" ? 0 : 1, max_attempts: 3,
    not_before: iso(10), locked_by: null, error: null, dedupe_key: null, created_at: iso(20), started_at: null,
    finished_at: null, updated_at: iso(2), ...p,
  });
  jobs.unshift(job);
  return job;
}
addJob({ type: "find_account", status: "done", hotel_id: hotels[2]!.id, updated_at: iso(300), finished_at: iso(300) });
addJob({ type: "list_reels", status: "failed", hotel_id: hotels[2]!.id, attempts: 3, error: "instaloader: 429 Too Many Requests (checkpoint required). Circuit breaker opened.", updated_at: iso(12), finished_at: iso(12) });
addJob({ type: "download_reel", status: "failed", hotel_id: hotels[1]!.id, attempts: 3, error: "yt-dlp exited 1: HTTP Error 404: reel unavailable", updated_at: iso(45), finished_at: iso(45) });
addJob({ type: "scout_reels", status: "running", hotel_id: hotels[1]!.id, locked_by: "worker-1", started_at: iso(1), updated_at: iso(1) });
addJob({ type: "inspect_and_cut", status: "queued", hotel_id: hotels[1]!.id });
addJob({ type: "export_hotel", status: "done", hotel_id: hotels[0]!.id, updated_at: iso(500), finished_at: iso(500) });

export const runners = (): z.infer<typeof RunnerRow>[] => [
  RunnerRow.parse({ id: "ig-runner-mac", kind: "local", status: "online", paused_until: null, pause_reason: null, last_seen: iso(0.2), requests_today: 112, budget_date: new Date().toISOString().slice(0, 10), created_at: iso(5000) }),
  RunnerRow.parse({ id: "worker-1", kind: "cloud", status: "online", paused_until: null, pause_reason: null, last_seen: iso(0.1), requests_today: 0, budget_date: new Date().toISOString().slice(0, 10), created_at: iso(5000) }),
];

export const fileName = (c: Clip) => clipFileName(hotels.find((h) => h.id === c.hotel_id)!.portal_id, c.category, c.slot);
export const nextId = (() => { let n = 0; return () => uuid(9, ++n); })();
export { CATEGORIES };
