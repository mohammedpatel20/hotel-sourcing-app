// Integration: migration 000006 (hotel decision after complete_job, terminal status, views, grants, keep-attempt requeue).
import { afterAll, describe, expect, it } from "vitest";
import { ANON_KEY, makeHotel, rest, rpc, signIn } from "./helpers";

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
  rpc<{ enqueued_job_id: string | null }>("apply_qc_action", { p_clip_id: clipId, p_action: action, p_rating: null, p_remark: remark, p_user: "test" });
const status = async (id: string) => (await rest<{ status: string }[]>(`hotels?id=eq.${id}&select=status`)).data[0]!.status;
const jobs = async (hotelId: string, type: string) => (await rest<{ id: string; status: string }[]>(`jobs?hotel_id=eq.${hotelId}&type=eq.${type}`)).data;

async function runningJob(hotelId: string, type = "inspect_and_cut", attempts = 1) {
  const worker = `itest-${Math.random().toString(36).slice(2)}`;
  const j = (
    await rest<{ id: string }[]>("jobs", {
      body: { type, runner: "cloud", payload: { hotelId }, hotel_id: hotelId, status: "running", locked_by: worker, attempts, started_at: new Date().toISOString() },
    })
  ).data[0]!;
  return { id: j.id, worker };
}

describe("migration 000006", () => {
  it("P3.1a: slot unfilled inside a running job -> export enqueued when complete_job runs", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    await qc(h.clips[1]!.id, "approve");
    const j = await runningJob(h.hotelId);
    // worker path: auto-reject + replace_clip_reel while its own job is running -> no export yet
    expect((await rpc("replace_clip_reel", { p_clip_id: h.clips[0]!.id, p_reason: "inspector_reject" })).data).toBeNull();
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(0);
    const done = await rpc<{ status: string }[]>("complete_job", { p_id: j.id, p_worker: j.worker });
    expect(done.data[0]!.status).toBe("done");
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(1);
    expect(await status(h.hotelId)).toBe("exporting");
  });

  it("S4: nothing approved and nothing left -> terminal no_usable_clips", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }]);
    await qc(h.clips[0]!.id, "reject", "bad");
    expect(await status(h.hotelId)).toBe("no_usable_clips");
    expect(await jobs(h.hotelId, "export_hotel")).toHaveLength(0);
  });

  it("S11: pending clips move a sourcing hotel to reviewing after complete_job", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }]);
    await rest(`hotels?id=eq.${h.hotelId}`, { method: "PATCH", body: { status: "sourcing" } });
    const j = await runningJob(h.hotelId);
    await rpc("complete_job", { p_id: j.id, p_worker: j.worker });
    expect(await status(h.hotelId)).toBe("reviewing");
  });

  it("P3.1f: fail_job p_keep_attempt requeues without consuming an attempt", async () => {
    const h = await hotel([]);
    const j = await runningJob(h.hotelId, "download_reel", 3);
    const r = await rpc<{ status: string; attempts: number }[]>("fail_job", {
      p_id: j.id, p_worker: j.worker, p_error: "challenge", p_retry_delay_seconds: 60, p_retry: true, p_keep_attempt: true,
    });
    expect(r.data[0]).toMatchObject({ status: "queued", attempts: 2 });
  });

  it("views hotel_summary + hotel_costs", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    await qc(h.clips[0]!.id, "approve");
    await rest("events", {
      body: [0.0125, 0.0075].map((c) => ({ entity: "job", entity_id: "x", hotel_id: h.hotelId, kind: "llm_call", data: { costUsd: c } })),
    });
    const cost = (await rest<{ llm_calls: number; cost_usd: number }[]>(`hotel_costs?hotel_id=eq.${h.hotelId}`)).data[0]!;
    expect(cost).toMatchObject({ llm_calls: 2, cost_usd: 0.02 });
    const { accessToken } = await signIn();
    const s = await rest<Record<string, unknown>[]>(`hotel_summary?id=eq.${h.hotelId}`, { key: ANON_KEY, token: accessToken });
    expect(s.status).toBe(200);
    expect(s.data[0]).toMatchObject({
      portal_id: h.portalId, clips_total: 2, clips_pending: 1, clips_approved: 1, slots_target: 10, cost_usd: 0.02, status: "reviewing",
    });
    const anon = await rest<unknown[]>(`hotel_summary?id=eq.${h.hotelId}`, { key: ANON_KEY });
    expect(anon.status === 401 || anon.status === 403 || (Array.isArray(anon.data) && anon.data.length === 0)).toBe(true);
  });

  it("S2: worker-only RPCs are not executable by authenticated; web RPCs are", async () => {
    const { accessToken } = await signIn();
    const as = { key: ANON_KEY, token: accessToken };
    const zero = "00000000-0000-4000-8000-0000000000aa";
    for (const [fn, args] of [
      ["claim_job", { p_runner: "cloud", p_worker: "x" }],
      ["complete_job", { p_id: zero, p_worker: "x" }],
      ["fail_job", { p_id: zero, p_worker: "x", p_error: "x" }],
      ["touch_job", { p_id: zero, p_worker: "x" }],
      ["requeue_stale_jobs", {}],
      ["pause_runner_jobs", { p_runner: "local", p_until: new Date().toISOString() }],
      ["replace_clip_reel", { p_clip_id: zero }],
      ["check_hotel_complete", { p_hotel_id: zero }],
    ] as const) {
      const r = await rpc(fn, args, as);
      expect([401, 403], fn).toContain(r.status);
    }
    // apply_qc_action / retry_job reachable: they run and raise P0002 (not found), not a permission error
    for (const [fn, args] of [["apply_qc_action", { p_clip_id: zero, p_action: "approve" }], ["retry_job", { p_id: zero }]] as const) {
      const r = await rpc<{ code?: string }>(fn, args, as);
      expect(r.data.code, fn).toBe("P0002");
    }
  });

  it("apply_qc_action records auth.uid() as user, ignoring p_user", async () => {
    const h = await hotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    const { accessToken, session } = await signIn();
    const uid = (session as { user: { id: string } }).user.id;
    const r = await rpc("apply_qc_action", { p_clip_id: h.clips[0]!.id, p_action: "approve", p_user: "spoofed" }, { key: ANON_KEY, token: accessToken });
    expect(r.status).toBe(200);
    const ev = (await rest<{ data: { user: string } }[]>(`events?entity_id=eq.${h.clips[0]!.id}&kind=eq.qc_action`)).data;
    expect(ev[0]!.data.user).toBe(uid);
  });
});
