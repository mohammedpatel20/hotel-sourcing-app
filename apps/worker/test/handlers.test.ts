import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleFindAccount } from "../src/handlers/find_account";
import { handleInspectAndCut } from "../src/handlers/inspect_and_cut";
import { handleReviseClip } from "../src/handlers/revise_clip";
import { handleScoutReels } from "../src/handlers/scout_reels";
import { ffmpeg } from "../src/media";
import { createFake, fakeCtx, job } from "./fake-supabase";

let dir: string;
let cover: Buffer;
let verticalMp4: Buffer;
let landscapeMp4: Buffer;
const env = { ...process.env };

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "hsa-handlers-"));
  process.env.LLM_MODE = "replay";
  process.env.FIXTURES_DIR = join(dir, "fixtures"); // empty: every call uses the synthetic fallback
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=540x960", "-frames:v", "1", join(dir, "c.jpg")]);
  const enc = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=10", ...enc, join(dir, "v.mp4")]);
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=5", ...enc, join(dir, "l.mp4")]);
  [cover, verticalMp4, landscapeMp4] = await Promise.all([readFile(join(dir, "c.jpg")), readFile(join(dir, "v.mp4")), readFile(join(dir, "l.mp4"))]);
}, 60_000);

afterAll(async () => {
  process.env = env;
  await rm(dir, { recursive: true, force: true });
});

const hotel = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(), portal_id: "H018", name: "Hotel Glam Milano", city: "Milan", country: "Italy",
  ig_hint: null, ig_handle: null, ig_account_type: null, coverage: null, verdict: null, status: "new", notes: null, ...over,
});

const reel = (hotelId: string, i: number, over: Record<string, unknown> = {}) => ({
  id: randomUUID(), hotel_id: hotelId, ig_code: `Cx${i}Code${i}`, ig_url: `https://www.instagram.com/reel/Cx${i}/`,
  cover_url: null, cover_path: `H018/covers/Cx${i}Code${i}.jpg`, caption: `reel ${i}`, duration_s: 15, taken_at: null,
  width: 1080, height: 1920, scout_category: null, scout_rejects: [], scout_score: null, scouted_at: null,
  picked: false, pick_rank: null, raw_path: null, downloaded_at: null, discarded: false, discard_reason: null,
  created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), ...over,
});

describe("find_account", () => {
  it("hint -> sets handle and enqueues list_reels", async () => {
    const h = hotel({ ig_hint: "@glam.milano" });
    const fake = createFake({ hotels: [h] });
    const { ctx, events } = fakeCtx(fake);
    await handleFindAccount(job("find_account", { hotelId: h.id }), ctx);
    expect(h).toMatchObject({ ig_handle: "glam.milano", ig_account_type: "hotel", status: "listing" });
    expect(fake.rpcs).toEqual([expect.objectContaining({ name: "enqueue_job", args: expect.objectContaining({ p_type: "list_reels", p_runner: "local", p_payload: { hotelId: h.id, handle: "glam.milano", limit: 60 } }) })]);
    expect(events.map((e) => e.kind)).toContain("llm_call");
  });

  it("none -> verdict not_found, no enqueue", async () => {
    const h = hotel({ name: "???" });
    const fake = createFake({ hotels: [h] });
    await handleFindAccount(job("find_account", { hotelId: h.id }), fakeCtx(fake).ctx);
    expect(h).toMatchObject({ ig_account_type: "none", verdict: "not_found", status: "not_found" });
    expect(fake.rpcs).toHaveLength(0);
  });
});

describe("scout_reels", () => {
  it("scouts covers, stores fields, allocates quota and enqueues downloads for picks", async () => {
    const h = hotel({ ig_handle: "glam.milano", ig_account_type: "hotel", status: "listing" });
    const reels = Array.from({ length: 24 }, (_, i) => reel(h.id, i));
    const fake = createFake({ hotels: [h], reels });
    for (const r of reels.slice(0, 20)) fake.files.set(`frames/${r.cover_path}`, cover); // 4 covers missing -> blank tiles
    await handleScoutReels(job("scout_reels", { hotelId: h.id }), fakeCtx(fake).ctx);

    expect(reels.every((r) => r.scouted_at)).toBe(true);
    expect(fake.files.has("frames/H018/grids/scout_1.jpg")).toBe(true);
    const usable = reels.filter((r) => r.scout_category).length;
    const picked = reels.filter((r) => r.picked);
    const enq = fake.rpcs.filter((r) => r.name === "enqueue_job");
    expect(enq).toHaveLength(picked.length);
    if (usable >= 1) {
      expect(h).toMatchObject({ verdict: "go", status: "sourcing" });
      expect(enq.every((e) => e.args.p_type === "download_reel" && e.args.p_payload.version === 1)).toBe(true);
      expect(picked.every((r) => r.pick_rank! >= 1)).toBe(true);
    } else {
      expect(h).toMatchObject({ verdict: "skip", status: "skipped" });
    }
    expect(h.coverage).toBeGreaterThanOrEqual(0);

    // retry: nothing is re-scouted, same picks, enqueue is deduped by the DB
    const before = reels.map((r) => r.scout_category);
    await handleScoutReels(job("scout_reels", { hotelId: h.id }), fakeCtx(fake).ctx);
    expect(reels.map((r) => r.scout_category)).toEqual(before);
  }, 60_000);

  it("pre-scouted reels with no usable reel -> skipped", async () => {
    const h = hotel({ ig_handle: "x", ig_account_type: "hotel", status: "listing" });
    const now = new Date().toISOString();
    const reels = [
      reel(h.id, 1, { scouted_at: now, scout_category: null, scout_rejects: ["dark"] }),
      reel(h.id, 2, { scouted_at: now, scout_category: null, scout_rejects: ["text"] }),
    ];
    const fake = createFake({ hotels: [h], reels });
    await handleScoutReels(job("scout_reels", { hotelId: h.id }), fakeCtx(fake).ctx);
    expect(h).toMatchObject({ verdict: "skip", status: "skipped", coverage: 0 });
    expect(fake.rpcs).toHaveLength(0);
  });
});

describe("inspect_and_cut", () => {
  it("keep -> encodes, uploads to clips bucket, inserts pending clip", async () => {
    const h = hotel({ status: "sourcing" });
    const r = reel(h.id, 1, { raw_path: "H018/Cx1Code1.mp4", scout_category: "Views" });
    const fake = createFake({ hotels: [h], reels: [r], clips: [] });
    fake.files.set("raw/H018/Cx1Code1.mp4", verticalMp4);
    const { ctx, events } = fakeCtx(fake);
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: r.id, category: "Views", slot: 2, version: 1 }), ctx);
    const clips = fake.tables.clips!;
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ qc_status: "pending", category: "Views", slot: 2, version: 1, storage_path: "H018/H018_Views_2_v1.mp4", crf: 22 });
    expect(clips[0]!.cuts).toEqual([{ start: 0.5, end: 9.5 }]);
    expect(fake.files.get("clips/H018/H018_Views_2_v1.mp4")!.length).toBe(clips[0]!.size_bytes);
    expect(fake.files.has("frames/H018/grids/inspect_Cx1Code1_v1.jpg")).toBe(true);
    expect(h.status).toBe("reviewing");
    expect(events.map((e) => e.kind)).toEqual(expect.arrayContaining(["llm_call", "clip_created"]));

    // idempotent retry
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: r.id, category: "Views", slot: 2, version: 1 }), ctx);
    expect(fake.tables.clips).toHaveLength(1);
  }, 60_000);

  it("landscape source -> rejected clip row + replace_clip_reel, no LLM call", async () => {
    const h = hotel({ status: "sourcing" });
    const r = reel(h.id, 1, { raw_path: "H018/L.mp4" });
    const fake = createFake({ hotels: [h], reels: [r], clips: [] });
    fake.files.set("raw/H018/L.mp4", landscapeMp4);
    const { ctx, events } = fakeCtx(fake);
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: r.id, category: "Rooms", slot: 1, version: 1 }), ctx);
    expect(fake.tables.clips).toEqual([expect.objectContaining({ qc_status: "rejected", issues: ["landscape"], cuts: [] })]);
    expect(fake.rpcs).toEqual([{ name: "replace_clip_reel", args: { p_clip_id: fake.tables.clips![0]!.id, p_reason: "spec_landscape" } }]);
    expect(events.some((e) => e.kind === "llm_call")).toBe(false);
  }, 30_000);

  it("retry after crash between auto-reject insert and replace_clip_reel still replaces once (REV S1)", async () => {
    const h = hotel({ status: "sourcing" });
    const r = reel(h.id, 1, { raw_path: "H018/L.mp4" });
    const rejected = { id: randomUUID(), hotel_id: h.id, reel_id: r.id, category: "Rooms", slot: 1, version: 1, cuts: [], issues: ["landscape"], qc_status: "rejected", remark: "auto: spec_landscape" };
    const fake = createFake({ hotels: [h], reels: [r], clips: [rejected] });
    const { ctx } = fakeCtx(fake);
    const payload = { hotelId: h.id, reelId: r.id, category: "Rooms", slot: 1, version: 1 } as const;
    await handleInspectAndCut(job("inspect_and_cut", payload), ctx);
    expect(fake.rpcs).toEqual([{ name: "replace_clip_reel", args: { p_clip_id: rejected.id, p_reason: "retry_after_crash" } }]);
    // replace_clip_reel discards the reel; a further retry is a no-op
    r.discarded = true;
    await handleInspectAndCut(job("inspect_and_cut", payload), ctx);
    expect(fake.rpcs).toHaveLength(1);
  });
});

describe("revise_clip", () => {
  const setup = (cuts: { start: number; end: number }[]) => {
    const h = hotel({ status: "reviewing" });
    const r = reel(h.id, 1, { raw_path: "H018/Cx1Code1.mp4" });
    const clip = { id: randomUUID(), hotel_id: h.id, reel_id: r.id, category: "FnB", slot: 1, version: 1, cuts, issues: [], qc_status: "needs_editing", remark: "logo at end" };
    const fake = createFake({ hotels: [h], reels: [r], clips: [clip] });
    fake.files.set("raw/H018/Cx1Code1.mp4", verticalMp4);
    return { fake, clip, h };
  };

  it("new cuts -> clip version 2 (pending), same reel and slot", async () => {
    const { fake, clip, h } = setup([{ start: 0.5, end: 9.5 }]);
    await handleReviseClip(job("revise_clip", { hotelId: h.id, clipId: clip.id, remark: "logo at end" }), fakeCtx(fake).ctx);
    const v2 = fake.tables.clips!.find((c) => c.version === 2)!;
    expect(v2).toMatchObject({ qc_status: "pending", reel_id: clip.reel_id, slot: 1, category: "FnB", cuts: [{ start: 1.5, end: 8.5 }], storage_path: "H018/H018_FnB_1_v2.mp4" });
    expect(fake.files.has("clips/H018/H018_FnB_1_v2.mp4")).toBe(true);
  }, 60_000);

  it("replace -> replace_clip_reel rpc, no new clip", async () => {
    const { fake, clip, h } = setup([{ start: 1, end: 4 }]);
    await handleReviseClip(job("revise_clip", { hotelId: h.id, clipId: clip.id, remark: "too short" }), fakeCtx(fake).ctx);
    expect(fake.tables.clips).toHaveLength(1);
    expect(fake.rpcs).toEqual([{ name: "replace_clip_reel", args: { p_clip_id: clip.id, p_reason: "revise_replace" } }]);
  }, 30_000);

  it("clip not needs_editing -> no-op", async () => {
    const { fake, clip, h } = setup([{ start: 1, end: 8 }]);
    clip.qc_status = "approved";
    await handleReviseClip(job("revise_clip", { hotelId: h.id, clipId: clip.id, remark: "x" }), fakeCtx(fake).ctx);
    expect(fake.tables.clips).toHaveLength(1);
    expect(fake.rpcs).toHaveLength(0);
  });
});
