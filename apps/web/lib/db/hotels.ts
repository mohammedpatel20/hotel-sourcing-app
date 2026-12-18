import {
  CATEGORIES, clipFileName, type CategorySlug, type ClipRow, type HotelDetailResponse, type HotelListItem, type HotelRow,
  type JobRow, type ReelRow,
} from "@hsa/shared";
import { check, type Db } from "@/lib/server/http";
import { signClipUrls } from "./signed-url";

const rows = <T>(x: unknown) => x as T[];

export async function listHotels(db: Db, opts: { status?: string; q?: string; verdict?: string }) {
  let q = db.from("hotel_summary").select("*").order("created_at", { ascending: false });
  const statuses = opts.status?.split(",").map((s) => s.trim()).filter(Boolean);
  if (statuses?.length) q = q.in("status", statuses);
  if (opts.verdict === "none") q = q.is("verdict", null);
  else if (opts.verdict) q = q.eq("verdict", opts.verdict);
  const term = opts.q?.trim().replace(/[%,()*]/g, " ").trim();
  if (term) q = q.or(`name.ilike.%${term}%,portal_id.ilike.%${term}%`);
  const sums = check(await q.limit(5000)) ?? [];
  if (!sums.length) return [];

  // Full hotel rows (hotel_summary carries only the list columns); chunked to keep the URL short.
  const full = new Map<string, HotelRow>();
  for (let i = 0; i < sums.length; i += 150) {
    const ids = sums.slice(i, i + 150).map((s) => s.id!);
    for (const h of rows<HotelRow>(check(await db.from("hotels").select("*").in("id", ids)))) full.set(h.id, h);
  }
  return sums.flatMap((s): (HotelListItem & { costUsd: number })[] => {
    const h = full.get(s.id!);
    if (!h) return [];
    return [{
      ...h,
      costUsd: Number(s.cost_usd ?? 0),
      // reels/picked are not in hotel_summary and not shown in the list UI.
      counts: {
        reels: 0, picked: 0,
        clips: {
          pending: s.clips_pending ?? 0, approved: s.clips_approved ?? 0,
          needs_editing: s.clips_needs_editing ?? 0, rejected: s.clips_rejected ?? 0,
        },
        activeJobs: s.active_jobs ?? 0, failedJobs: s.failed_jobs ?? 0,
      },
    }];
  });
}

export async function getHotelDetail(db: Db, id: string): Promise<HotelDetailResponse | null> {
  const hotel = check(await db.from("hotels").select("*").eq("id", id).maybeSingle()) as HotelRow | null;
  if (!hotel) return null;
  const [reels, allClips, jobs] = await Promise.all([
    db.from("reels").select("*").eq("hotel_id", id).order("scout_category").order("pick_rank", { nullsFirst: false }),
    db.from("clips").select("*").eq("hotel_id", id).order("version", { ascending: false }),
    db.from("jobs").select("*").eq("hotel_id", id).order("created_at", { ascending: false }).limit(50),
  ]);
  const clips = rows<ClipRow>(check(allClips));
  const urls = await signClipUrls(db, clips.filter((c) => c.storage_path).map((c) => c.storage_path!));
  const categories = CATEGORIES.map((cat) => {
    const slug = cat.slug as CategorySlug;
    const mine = clips.filter((c) => c.category === slug);
    const current = new Map<number, ClipRow>();
    for (const c of mine) if (!current.has(c.slot)) current.set(c.slot, c); // newest version first
    const cur = [...current.values()].sort((a, b) => a.slot - b.slot);
    return {
      category: slug,
      quota: cat.quota,
      clips: cur.map((c) => ({
        ...c,
        url: c.storage_path ? (urls.get(c.storage_path) ?? null) : null,
        fileName: clipFileName(hotel.portal_id, slug, c.slot),
      })),
      history: mine.filter((c) => current.get(c.slot) !== c),
    };
  });
  return { hotel, reels: rows<ReelRow>(check(reels)), categories, jobs: rows<JobRow>(check(jobs)) };
}
