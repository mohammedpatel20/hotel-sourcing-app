import { delay, http, HttpResponse } from "msw";
import Papa from "papaparse";
import {
  HotelDetailResponse, HotelImportRow, ImportRequest, ImportResponse, JobRetryResponse,
  JobsListResponse, QC_ACTION_TO_STATUS, QcActionInput, QcActionResponse, ReviewQueueResponse, RunnersResponse,
  SignedUrlResponse, HotelRow, type ApiError, type JobStatus,
} from "@hsa/shared/schemas";
import { HotelListResponseWithCost } from "@/lib/schemas";
import { CATEGORIES } from "@hsa/shared/rules";
import { addJob, clips, fileName, history, hotels, jobs, nextId, reels, runners, VIDEO_URL } from "./data";

const err = (status: number, code: ApiError["error"]["code"], message: string, details?: unknown) =>
  HttpResponse.json({ error: { code, message, details } } satisfies ApiError, { status });

const counts = (hotelId: string) => {
  const cur = clips.filter((c) => c.hotel_id === hotelId);
  const n = (s: string) => cur.filter((c) => c.qc_status === s).length;
  const js = jobs.filter((j) => j.hotel_id === hotelId);
  return {
    reels: reels.filter((r) => r.hotel_id === hotelId).length,
    picked: reels.filter((r) => r.hotel_id === hotelId && r.picked).length,
    clips: { pending: n("pending"), approved: n("approved"), needs_editing: n("needs_editing"), rejected: n("rejected") },
    activeJobs: js.filter((j) => j.status === "queued" || j.status === "running").length,
    failedJobs: js.filter((j) => j.status === "failed").length,
  };
};
const withUrl = (c: (typeof clips)[number]) => ({ ...c, url: c.storage_path ? VIDEO_URL : null, fileName: fileName(c) });

const mockCost = (id: string) => (hotels.findIndex((h) => h.id === id) + 1) * 0.37;

export const handlers = [
  http.get("/api/costs", () => {
    const costs = hotels.slice(0, 2).map((h) => ({ hotelId: h.id, llmCalls: 12, costUsd: mockCost(h.id) }));
    return HttpResponse.json({ costs, totalUsd: costs.reduce((a, c) => a + c.costUsd, 0) });
  }),
  http.get("/api/hotels", async ({ request }) => {
    await delay(60);
    const u = new URL(request.url);
    const statuses = u.searchParams.get("status")?.split(",").filter(Boolean);
    const q = u.searchParams.get("q")?.toLowerCase();
    const verdict = u.searchParams.get("verdict");
    const list = hotels
      .filter((h) => !statuses || statuses.includes(h.status))
      .filter((h) => !verdict || (verdict === "none" ? h.verdict === null : h.verdict === verdict))
      .filter((h) => !q || h.name.toLowerCase().includes(q) || h.portal_id.toLowerCase().includes(q))
      .map((h) => ({ ...h, counts: counts(h.id), costUsd: mockCost(h.id) }));
    return HttpResponse.json(HotelListResponseWithCost.parse({ hotels: list }));
  }),

  http.post("/api/hotels/import", async ({ request }) => {
    await delay(120);
    const parsedReq = ImportRequest.safeParse(await request.json());
    if (!parsedReq.success) return err(400, "bad_request", "invalid body", parsedReq.error.issues);
    const body = parsedReq.data;
    const rawRows = "csv" in body ? Papa.parse<Record<string, string>>(body.csv, { header: true, skipEmptyLines: true }).data : body.rows;
    const out = { inserted: 0, skipped: [] as { portalId: string; reason: "duplicate" }[], errors: [] as { row: number; message: string }[], hotelIds: [] as string[] };
    rawRows.forEach((raw, i) => {
      const r = HotelImportRow.safeParse(raw);
      if (!r.success) return void out.errors.push({ row: i + 1, message: r.error.issues.map((x) => `${x.path.join(".")}: ${x.message}`).join("; ") });
      if (hotels.some((h) => h.portal_id === r.data.hotel_id)) return void out.skipped.push({ portalId: r.data.hotel_id, reason: "duplicate" });
      const now = new Date().toISOString();
      const h = HotelRow.parse({
        id: nextId(), portal_id: r.data.hotel_id, name: r.data.hotel_name, city: r.data.city, country: r.data.country,
        ig_hint: r.data.ig_hint, ig_handle: null, ig_account_type: null, coverage: null, verdict: null,
        status: body.start ? "finding" : "new", notes: null, created_at: now, updated_at: now,
      });
      hotels.unshift(h);
      if (body.start) addJob({ type: "find_account", status: "queued", hotel_id: h.id });
      out.inserted++;
      out.hotelIds.push(h.id);
    });
    return HttpResponse.json(ImportResponse.parse(out), { status: 201 });
  }),

  http.get("/api/hotels/:id", async ({ params }) => {
    await delay(60);
    const hotel = hotels.find((h) => h.id === params.id);
    if (!hotel) return err(404, "not_found", "hotel not found");
    const cur = clips.filter((c) => c.hotel_id === hotel.id);
    return HttpResponse.json(
      HotelDetailResponse.parse({
        hotel,
        reels: reels.filter((r) => r.hotel_id === hotel.id),
        categories: CATEGORIES.map((c) => ({
          category: c.slug,
          quota: c.quota,
          clips: cur.filter((x) => x.category === c.slug).sort((a, b) => a.slot - b.slot).map(withUrl),
          history: history.filter((x) => x.hotel_id === hotel.id && x.category === c.slug),
        })),
        jobs: jobs.filter((j) => j.hotel_id === hotel.id).slice(0, 50),
      }),
    );
  }),

  http.get("/api/qc/queue", async ({ request }) => {
    await delay(60);
    const u = new URL(request.url);
    const limit = Number(u.searchParams.get("limit") ?? 50);
    const hotelId = u.searchParams.get("hotelId");
    const pending = clips.filter((c) => c.qc_status === "pending" && c.storage_path && (!hotelId || c.hotel_id === hotelId));
    const items = pending.slice(0, limit).map((c) => {
      const reel = reels.find((r) => r.id === c.reel_id)!;
      const h = hotels.find((x) => x.id === c.hotel_id)!;
      return {
        ...withUrl(c),
        hotel: { id: h.id, portal_id: h.portal_id, name: h.name, city: h.city },
        reel: { id: reel.id, ig_code: reel.ig_code, ig_url: reel.ig_url, duration_s: reel.duration_s },
      };
    });
    return HttpResponse.json(ReviewQueueResponse.parse({ clips: items, total: pending.length }));
  }),

  http.post("/api/qc", async ({ request }) => {
    await delay(80);
    const parsed = QcActionInput.safeParse(await request.json());
    if (!parsed.success) return err(400, "bad_request", "invalid body", parsed.error.issues);
    const { clipId, action, rating, remark } = parsed.data;
    const clip = clips.find((c) => c.id === clipId);
    if (!clip) return err(404, "not_found", "clip not found");
    const target = QC_ACTION_TO_STATUS[action];
    if (clip.qc_status === target) return HttpResponse.json(QcActionResponse.parse({ clip, enqueuedJobId: null }));
    if (clip.qc_status !== "pending") return err(409, "conflict", `clip already ${clip.qc_status}`);
    Object.assign(clip, { qc_status: target, rating: rating ?? null, remark: remark ?? null, reviewed_at: new Date().toISOString() });
    let enqueuedJobId: string | null = null;
    if (action === "needs_editing") enqueuedJobId = addJob({ type: "revise_clip", status: "queued", hotel_id: clip.hotel_id }).id;
    if (action === "reject") enqueuedJobId = addJob({ type: "download_reel", status: "queued", hotel_id: clip.hotel_id }).id;
    return HttpResponse.json(QcActionResponse.parse({ clip, enqueuedJobId }));
  }),

  http.get("/api/jobs", async ({ request }) => {
    await delay(60);
    const u = new URL(request.url);
    const status = u.searchParams.get("status");
    const type = u.searchParams.get("type");
    const hotelId = u.searchParams.get("hotelId");
    const limit = Number(u.searchParams.get("limit") ?? 100);
    const base = jobs.filter((j) => !hotelId || j.hotel_id === hotelId);
    const cnt: Record<JobStatus, number> = { queued: 0, running: 0, done: 0, failed: 0 };
    for (const j of base) cnt[j.status]++;
    const list = base.filter((j) => (!status || j.status === status) && (!type || j.type === type)).slice(0, limit);
    return HttpResponse.json(JobsListResponse.parse({ jobs: list, counts: cnt }));
  }),

  http.post("/api/jobs/:id/retry", async ({ params }) => {
    await delay(80);
    const job = jobs.find((j) => j.id === params.id);
    if (!job) return err(404, "not_found", "job not found");
    if (job.status === "queued" || job.status === "running") return err(409, "conflict", "job is queued or running");
    Object.assign(job, { status: "queued", attempts: 0, error: null, updated_at: new Date().toISOString() });
    return HttpResponse.json(JobRetryResponse.parse({ job }));
  }),

  http.get("/api/runners", async () => HttpResponse.json(RunnersResponse.parse({ runners: runners() }))),

  http.get("/api/clips/:id/url", async ({ params }) => {
    const c = clips.find((x) => x.id === params.id);
    if (!c?.storage_path) return err(404, "not_found", "no file");
    return HttpResponse.json(SignedUrlResponse.parse({ url: VIDEO_URL, expiresAt: new Date(Date.now() + 3600_000).toISOString() }));
  }),
];
