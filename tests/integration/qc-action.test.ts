import { afterEach, describe, expect, it } from "vitest";
import { makeHotel, rest, rpc, type Fixture } from "./helpers";

type Res = { clip: { id: string; qc_status: string; rating: number | null }; enqueued_job_id: string | null };
const qc = (clipId: string, action: string, remark: string | null = null, rating: number | null = null) =>
  rpc<Res>("apply_qc_action", { p_clip_id: clipId, p_action: action, p_rating: rating, p_remark: remark, p_user: "test" });
const jobs = async (hotelId: string, type: string) =>
  (await rest<{ id: string; payload: Record<string, unknown>; runner: string }[]>(`jobs?hotel_id=eq.${hotelId}&type=eq.${type}&order=created_at`)).data;
const events = async (hotelId: string, kind: string) => (await rest<unknown[]>(`events?hotel_id=eq.${hotelId}&kind=eq.${kind}`)).data;

const fixtures: Fixture[] = [];
afterEach(async () => {
  while (fixtures.length) await fixtures.pop()!.cleanup();
});
const hotel = async (...a: Parameters<typeof makeHotel>) => {
  const f = await makeHotel(...a);
  fixtures.push(f);
  return f;
};

describe("apply_qc_action", () => {
  it("approve twice = one event, second call no-op", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    const a = await qc(h.clips[0]!.id, "approve", null, 5);
    expect(a.status).toBe(200);
    expect(a.data.clip.qc_status).toBe("approved");
    expect(a.data.clip.rating).toBe(5);
    const b = await qc(h.clips[0]!.id, "approve", null, 5);
    expect(b.status).toBe(200);
    expect(b.data.enqueued_job_id).toBeNull();
    expect(await events(h.hotelId, "qc_action")).toHaveLength(1);
  });

  it("conflicting action on a decided clip -> HS409; unknown clip -> P0002", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }]);
    await qc(h.clips[0]!.id, "approve");
    const r = await qc(h.clips[0]!.id, "reject", "bad");
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect((r.data as unknown as { code: string }).code).toBe("HS409");
    const nf = await qc("00000000-0000-4000-8000-0000000000aa", "approve");
    expect((nf.data as unknown as { code: string }).code).toBe("P0002");
  });

  it("needs_editing enqueues exactly one revise_clip", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    const r = await qc(h.clips[0]!.id, "needs_editing", "trim the start");
    expect(r.data.enqueued_job_id).toBeTruthy();
    await qc(h.clips[0]!.id, "needs_editing", "trim the start");
    const j = await jobs(h.hotelId, "revise_clip");
    expect(j).toHaveLength(1);
    expect(j[0]!.payload).toMatchObject({ clipId: h.clips[0]!.id, remark: "trim the start" });
  });

  it("reject picks next same-category reel and enqueues download_reel version+1", async () => {
    const h = await hotel([
      { category: "Views", picked: true, rank: 1 },
      { category: "Views", picked: false, rank: 3 },
      { category: "Views", picked: false, rank: 2 },
      { category: "Rooms", picked: false, rank: 1 },
    ]);
    const r = await qc(h.clips[0]!.id, "reject", "blurry");
    expect(r.data.clip.qc_status).toBe("rejected");
    const j = await jobs(h.hotelId, "download_reel");
    expect(j).toHaveLength(1);
    expect(j[0]!.runner).toBe("local");
    expect(j[0]!.payload).toMatchObject({ reelId: h.reels[2]!.id, category: "Views", slot: 1, version: 2, igCode: h.reels[2]!.ig_code });
    const reels = (await rest<{ id: string; discarded: boolean; picked: boolean; discard_reason: string | null }[]>(`reels?hotel_id=eq.${h.hotelId}`)).data;
    expect(reels.find((x) => x.id === h.reels[0]!.id)).toMatchObject({ discarded: true, discard_reason: "qc_reject" });
    expect(reels.find((x) => x.id === h.reels[2]!.id)!.picked).toBe(true);
    expect(reels.find((x) => x.id === h.reels[3]!.id)!.picked).toBe(false);
  });

  it("reject with an already downloaded candidate enqueues inspect_and_cut", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Views", picked: false, rank: 2, raw: true }]);
    await qc(h.clips[0]!.id, "reject", "x");
    expect(await jobs(h.hotelId, "download_reel")).toHaveLength(0);
    const j = await jobs(h.hotelId, "inspect_and_cut");
    expect(j[0]!.payload).toMatchObject({ reelId: h.reels[1]!.id, slot: 1, version: 2 });
  });

  it("reject without candidate -> slot_unfilled, no job; other clips approved -> export", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    await qc(h.clips[1]!.id, "approve");
    const r = await qc(h.clips[0]!.id, "reject", "bad");
    expect(await events(h.hotelId, "slot_unfilled")).toHaveLength(1);
    expect(await jobs(h.hotelId, "download_reel")).toHaveLength(0);
    // slot unfilled + remaining clip approved -> export enqueued by the reject path
    expect(r.data.enqueued_job_id).toBeTruthy();
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(1);
  });

  it("all approved -> export_hotel enqueued once", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    const a = await qc(h.clips[0]!.id, "approve");
    expect(a.data.enqueued_job_id).toBeNull();
    const b = await qc(h.clips[1]!.id, "approve");
    expect(b.data.enqueued_job_id).toBeTruthy();
    await qc(h.clips[1]!.id, "approve");
    const j = await jobs(h.hotelId, "export_hotel");
    expect(j).toHaveLength(1);
    expect(j[0]!.payload).toMatchObject({ hotelId: h.hotelId, portalId: h.portalId });
    // direct re-check is idempotent
    const again = await rpc<string>("check_hotel_complete", { p_hotel_id: h.hotelId });
    expect(again.data).toBe(j[0]!.id);
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(1);
  });

  it("anon cannot execute the RPCs", async () => {
    const { ANON_KEY } = await import("./helpers");
    const r = await rpc("check_hotel_complete", { p_hotel_id: "00000000-0000-4000-8000-0000000000aa" }, { key: ANON_KEY });
    expect([401, 403]).toContain(r.status);
  });
});
