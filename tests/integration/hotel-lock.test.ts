// Regression for the complete_job deadlock found in Phase 4 prep (migration 000007):
// many jobs of the SAME hotel completing concurrently must never return 40P01.
import { afterAll, describe, expect, it } from "vitest";
import { makeHotel, rest, rpc } from "./helpers";

const cleanups: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const c of cleanups) await c();
});

async function runningJob(hotelId: string) {
  const worker = `lock-${Math.random().toString(36).slice(2)}`;
  const j = (
    await rest<{ id: string }[]>("jobs", {
      body: { type: "inspect_and_cut", runner: "cloud", payload: { hotelId }, hotel_id: hotelId, status: "running", locked_by: worker, attempts: 1, started_at: new Date().toISOString() },
    })
  ).data[0]!;
  return { id: j.id, worker };
}

describe("hotel lock (migration 000007)", () => {
  it("12 concurrent complete_job calls on one hotel, 5 rounds: no deadlock, all done", async () => {
    const h = await makeHotel([{ category: "Views", picked: true, rank: 1 }]);
    cleanups.push(h.cleanup);
    for (let round = 0; round < 5; round++) {
      const js = await Promise.all(Array.from({ length: 12 }, () => runningJob(h.hotelId)));
      const results = await Promise.all(js.map((j) => rpc<{ status: string }[]>("complete_job", { p_id: j.id, p_worker: j.worker })));
      for (const r of results) {
        expect(JSON.stringify(r)).not.toMatch(/deadlock|40P01/);
        expect(r.data[0]?.status).toBe("done");
      }
    }
  }, 60_000);
});
