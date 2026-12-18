import { beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/lib/log";
import { createMockBridge, type MockBridge } from "../src/lib/bridge-mock";
import { clipIdFor } from "../src/pipeline/db";
import { webHandlers } from "../src/pipeline/handlers";
import { configureLlm } from "../src/pipeline/llm";
import { PipelineRunner } from "../src/pipeline/loop";
import { materializeNext } from "../src/pipeline/materialize";
import { FakeSupabase, seedHotel } from "./helpers/fake-supabase";
import { makeCtx, WORKER } from "./helpers/ctx";
import { quiet } from "./helpers/quiet";

// Hotel reassigned to this user: web_assign_hotel cleared clips.local_name and reels.raw_local; the files are on the
// previous owner's disk. The pipeline re-creates them here (same id/version/cuts) when it has nothing else to do.
let db: FakeSupabase;
let bridge: MockBridge;
beforeEach(() => {
  quiet();
  configureLlm({ mode: "replay", apiKey: null, replay: new Map() });
  db = new FakeSupabase();
  bridge = createMockBridge();
});

async function reassigned(patch: Record<string, unknown> = {}) {
  const h = seedHotel(db, { status: "reviewing", ig_handle: "hotelmi", ig_account_type: "hotel", ...patch });
  const reel = db.defaults("reels", { hotel_id: h.id, ig_code: "FXQlivqRf96", ig_url: "https://www.instagram.com/reel/FXQlivqRf96/", scout_category: "Views", picked: true, raw_local: false });
  const backup = db.defaults("reels", { hotel_id: h.id, ig_code: "FXbackup01", ig_url: "https://www.instagram.com/reel/FXbackup01/", scout_category: "Views", picked: false });
  db.table("reels").push(reel, backup);
  const mk = async (category: string, qc_status: string) =>
    db.defaults("clips", { id: await clipIdFor(h.id, category as never, 1, 1), hotel_id: h.id, reel_id: reel.id, category, slot: 1, version: 1, cuts: [{ start: 1, end: 7 }], qc_status, local_name: null, poster_b64: "AAAA" });
  const approved = await mk("Rooms", "approved");
  const pending = await mk("Views", "pending");
  const rejected = await mk("Dining", "rejected");
  db.table("clips").push(approved, pending, rejected);
  return { h, reel, backup, approved, pending, rejected };
}

describe("materializeNext", () => {
  it("re-creates pending first, then approved; skips rejected; no new rows; then nothing left", async () => {
    const { h, pending, approved, rejected } = await reassigned();
    const ctx = makeCtx(db, bridge);
    const skip = new Set<string>();
    expect(await materializeNext(ctx, skip)).toBe(true);
    expect(pending.local_name).toBe(`${pending.id}_v1.mp4`);
    expect(approved.local_name).toBeNull();
    expect(bridge.calls.map((c) => c.kind)).toEqual(["reel.download", "clip.cut"]);
    expect(await materializeNext(ctx, skip)).toBe(true);
    expect(approved.local_name).toBe(`${approved.id}_v1.mp4`);
    expect(approved.qc_status).toBe("approved");
    expect(await materializeNext(ctx, skip)).toBe(false);
    expect(rejected.local_name).toBeNull();
    expect(db.table("clips")).toHaveLength(3);
    expect(bridge.calls.filter((c) => c.kind === "reel.download")).toHaveLength(1);
    const read = await bridge.call({ kind: "clip.read", hotelId: h.id, localName: pending.local_name, offset: 0, length: 10 });
    expect(read.ok).toBe(true);
  });

  it("ignores exported hotels and hotels of other users", async () => {
    await reassigned({ status: "exported" });
    await reassigned({ owner_id: "someone-else", portal_id: "H021" });
    expect(await materializeNext(makeCtx(db, bridge), new Set())).toBe(false);
    expect(bridge.calls).toHaveLength(0);
  });

  it("pending clip whose reel is gone on IG -> replacement reel; approved one is skipped for the session", async () => {
    const { pending, approved, backup } = await reassigned();
    const ctx = makeCtx(db, bridge);
    const skip = new Set<string>();
    bridge.failNext("reel.download", "IG_NOT_FOUND", 2);
    expect(await materializeNext(ctx, skip)).toBe(true);
    expect(pending.qc_status).toBe("rejected");
    expect(db.jobs("download_reel")[0]!.payload).toMatchObject({ reelId: backup.id, version: 2 });
    expect(await materializeNext(ctx, skip)).toBe(true);
    expect(skip).toEqual(new Set([pending.id, approved.id]));
    expect(await materializeNext(ctx, skip)).toBe(false);
  });
});

describe("PipelineRunner idle sweep", () => {
  it("no job to claim -> re-creates a missing clip; IG not usable -> does not touch IG", async () => {
    const { pending } = await reassigned();
    const r = new PipelineRunner({ supabase: db as never, bridge, userId: "user-1", workerId: WORKER, log: createLogger("test"), handlers: webHandlers });
    await r.hello();
    expect(await r.tick()).toBe(true);
    expect(pending.local_name).toBe(`${pending.id}_v1.mp4`);

    const b2 = createMockBridge({ hello: { igLoggedIn: false } });
    const { pending: p2 } = await reassigned({ portal_id: "H022" });
    const r2 = new PipelineRunner({ supabase: db as never, bridge: b2, userId: "user-1", workerId: WORKER, log: createLogger("test"), handlers: webHandlers });
    await r2.hello();
    expect(await r2.tick()).toBe(false);
    expect(p2.local_name).toBeNull();
    expect(b2.calls.map((c) => c.kind)).toEqual(["hello"]);
  });
});
