// Migration 000008 (Gate 3 Should-fix): SF1 failed slot job no longer leaves a hotel stuck;
// SF3 concurrent rejects in one category pick different backup reels (SKIP LOCKED).
import { afterAll, describe, expect, it } from "vitest";
import { makeHotel, rest, rpc } from "./helpers";

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const c of cleanups) await c();
});
const hotel = async (...a: Parameters<typeof makeHotel>) => {
  const h = await makeHotel(...a);
  cleanups.push(h.cleanup);
  return h;
};
const qc = (clipId: string, action: string, remark: string | null = null) =>
  rpc("apply_qc_action", { p_clip_id: clipId, p_action: action, p_rating: null, p_remark: remark, p_user: "test" });
const jobs = async (hotelId: string, type: string) =>
  (await rest<{ id: string; status: string; payload: { reelId?: string } }[]>(`jobs?hotel_id=eq.${hotelId}&type=eq.${type}`)).data;
const status = async (id: string) => (await rest<{ status: string }[]>(`hotels?id=eq.${id}&select=status`)).data[0]!.status;

describe("migration 000008", () => {
  it("SF1: last slot job fails permanently -> slot_unfilled event + export enqueued", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }]);
    const worker = `sf1-${Math.random().toString(36).slice(2)}`;
    const j = (
      await rest<{ id: string }[]>("jobs", {
        body: {
          type: "download_reel", runner: "local", hotel_id: h.hotelId, status: "running", locked_by: worker,
          attempts: 1, max_attempts: 1, started_at: new Date().toISOString(),
          payload: { hotelId: h.hotelId, category: "Rooms", slot: 1, version: 1 },
        },
      })
    ).data[0]!;
    await qc(h.clips[0]!.id, "approve");
    // the slot job is still running, so approving the other slot must not export yet
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(0);
    const r = await rpc<{ status: string }[]>("fail_job", { p_id: j.id, p_worker: worker, p_error: "boom" });
    expect(r.data[0]!.status).toBe("failed");
    const ev = (await rest<unknown[]>(`events?hotel_id=eq.${h.hotelId}&kind=eq.slot_unfilled`)).data;
    expect(ev.length).toBeGreaterThanOrEqual(1);
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(1);
    expect(await status(h.hotelId)).toBe("exporting");
  });

  it("SF3: two concurrent rejects in one category take two different backup reels", async () => {
    const h = await hotel([
      { category: "Views", picked: true, rank: 1 },
      { category: "Views", picked: true, rank: 2 },
      { category: "Views", picked: false, rank: 3 },
      { category: "Views", picked: false, rank: 4 },
    ]);
    await Promise.all([qc(h.clips[0]!.id, "reject", "text overlay"), qc(h.clips[1]!.id, "reject", "logo")]);
    const downloads = await jobs(h.hotelId, "download_reel");
    expect(downloads).toHaveLength(2);
    expect(new Set(downloads.map((d) => d.payload.reelId)).size).toBe(2);
    const unfilled = (await rest<unknown[]>(`events?hotel_id=eq.${h.hotelId}&kind=eq.slot_unfilled`)).data;
    expect(unfilled).toHaveLength(0);
  });
});
