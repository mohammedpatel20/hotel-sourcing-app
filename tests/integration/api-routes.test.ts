import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeHotel, rest, sessionCookie, signIn, type Fixture } from "./helpers";

// Needs the web dev server (default http://localhost:3190; set API_BASE) and the local Supabase stack.
const BASE = process.env.API_BASE ?? "http://localhost:3190";
let cookie = "";
const fixtures: Fixture[] = [];
const importedPortalIds: string[] = [];

async function api<T = any>(method: string, path: string, body?: unknown, auth = true) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(auth ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as T };
}

beforeAll(async () => {
  cookie = sessionCookie((await signIn()).session);
});
afterAll(async () => {
  while (fixtures.length) await fixtures.pop()!.cleanup();
  for (const p of importedPortalIds) await rest(`hotels?portal_id=eq.${p}`, { method: "DELETE" });
});

describe("auth", () => {
  it("401 ApiError without a session", async () => {
    const r = await api("GET", "/api/hotels", undefined, false);
    expect(r.status).toBe(401);
    expect(r.data.error.code).toBe("unauthorized");
  });
});

describe("hotels / import", () => {
  const pid = `IMP${Date.now().toString(36)}`;
  it("imports csv, skips duplicates, reports invalid rows, enqueues find_account", async () => {
    importedPortalIds.push(pid, `${pid}b`);
    const csv = `hotel_id,hotel_name,city,country,ig_hint\n${pid},Imp Hotel,Paris,France,\n${pid}b,Imp Two,,,@imp2\nbad id!,X,,,\n${pid},Dup,,,\n`;
    const r = await api("POST", "/api/hotels/import", { csv });
    expect(r.status).toBe(201);
    expect(r.data.inserted).toBe(2);
    expect(r.data.skipped).toEqual([{ portalId: pid, reason: "duplicate" }]);
    expect(r.data.errors).toHaveLength(1);
    expect(r.data.errors[0].row).toBe(3);
    const jobs = (await rest<{ type: string }[]>(`jobs?hotel_id=in.(${r.data.hotelIds.join(",")})`)).data;
    expect(jobs.filter((j) => j.type === "find_account")).toHaveLength(2);
    const again = await api("POST", "/api/hotels/import", { rows: [{ hotel_id: pid, hotel_name: "Imp Hotel" }] });
    expect(again.status).toBe(201);
    expect(again.data.inserted).toBe(0);
    // The hsa-worker container (MVP worker, fixture IG) may already have run find_account and moved a hotel on to
    // listing (list_reels queued): accept both instead of racing it (known flake).
    const list = await api("GET", `/api/hotels?q=${pid}`);
    expect(list.status).toBe(200);
    expect(list.data.hotels).toHaveLength(2);
    for (const h of list.data.hotels) expect(["finding", "listing"]).toContain(h.status);
    expect(list.data.hotels[0].counts.activeJobs).toBeGreaterThanOrEqual(1);
  });
  it("400 on bad body", async () => {
    const r = await api("POST", "/api/hotels/import", { nope: 1 });
    expect(r.status).toBe(400);
    expect(r.data.error.code).toBe("bad_request");
  });
});

describe("hotel detail, queue, qc, clip url", () => {
  it("full flow", async () => {
    const h = await makeHotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    fixtures.push(h);
    const d = await api("GET", `/api/hotels/${h.hotelId}`);
    expect(d.status).toBe(200);
    expect(d.data.categories.map((c: any) => c.category)).toEqual(["Views", "Unique", "Rooms", "FnB", "Surroundings", "Amenities"]);
    expect(d.data.categories[0].clips[0].fileName).toBe(`${h.portalId}_Views_1.mp4`);
    expect((await api("GET", `/api/hotels/00000000-0000-4000-8000-0000000000aa`)).status).toBe(404);
    expect((await api("GET", `/api/hotels/not-a-uuid`)).status).toBe(400);

    const q = await api("GET", `/api/qc/queue?hotelId=${h.hotelId}`);
    expect(q.status).toBe(200);
    expect(q.data.total).toBe(2);
    expect(q.data.clips[0].hotel.portal_id).toBe(h.portalId);

    const bad = await api("POST", "/api/qc", { clipId: h.clips[0]!.id, action: "reject" });
    expect(bad.status).toBe(400);
    const a = await api("POST", "/api/qc", { clipId: h.clips[0]!.id, action: "approve", rating: 4 });
    expect(a.status).toBe(200);
    expect(a.data.clip.qc_status).toBe("approved");
    expect(a.data.enqueuedJobId).toBeNull();
    const again = await api("POST", "/api/qc", { clipId: h.clips[0]!.id, action: "approve", rating: 4 });
    expect(again.status).toBe(200);
    const conflict = await api("POST", "/api/qc", { clipId: h.clips[0]!.id, action: "reject", remark: "x" });
    expect(conflict.status).toBe(409);
    expect(conflict.data.error.code).toBe("conflict");
    expect((await api("POST", "/api/qc", { clipId: "00000000-0000-4000-8000-0000000000aa", action: "approve" })).status).toBe(404);

    const nf = await api("GET", `/api/clips/${h.clips[0]!.id}/url`);
    expect(nf.status).toBe(404); // fixture has no real file in storage
    expect((await api("GET", `/api/clips/00000000-0000-4000-8000-0000000000aa/url`)).status).toBe(404);
  });
});

describe("jobs / runners", () => {
  it("lists, counts, retries", async () => {
    const h = await makeHotel([{ category: "Views", picked: true, rank: 1 }]);
    fixtures.push(h);
    const created = (
      await rest<{ id: string }[]>("jobs", { body: { type: "scout_reels", runner: "cloud", hotel_id: h.hotelId, status: "failed", payload: { hotelId: h.hotelId } } })
    ).data[0]!;
    const list = await api("GET", `/api/jobs?hotelId=${h.hotelId}&status=failed`);
    expect(list.status).toBe(200);
    expect(list.data.jobs).toHaveLength(1);
    expect(list.data.counts.failed).toBe(1);
    expect((await api("GET", "/api/jobs?limit=abc")).status).toBe(400);
    const r = await api("POST", `/api/jobs/${created.id}/retry`);
    expect(r.status).toBe(200);
    expect(r.data.job.status).toBe("queued");
    expect((await api("POST", `/api/jobs/${created.id}/retry`)).status).toBe(409);
    expect((await api("POST", `/api/jobs/00000000-0000-4000-8000-0000000000aa/retry`)).status).toBe(404);
    const rn = await api("GET", "/api/runners");
    expect(rn.status).toBe(200);
    expect(Array.isArray(rn.data.runners)).toBe(true);
  });
});
