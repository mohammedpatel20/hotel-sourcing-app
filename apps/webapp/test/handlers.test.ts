import { beforeEach, describe, expect, it } from "vitest";
import { createMockBridge, type MockBridge } from "../src/lib/bridge-mock";
import { clipIdFor } from "../src/pipeline/db";
import { handleDownloadReel } from "../src/pipeline/handlers/download_reel";
import { handleExportHotel } from "../src/pipeline/handlers/export_hotel";
import { handleFindAccount } from "../src/pipeline/handlers/find_account";
import { handleInspectAndCut } from "../src/pipeline/handlers/inspect_and_cut";
import { handleListReels } from "../src/pipeline/handlers/list_reels";
import { handleReviseClip } from "../src/pipeline/handlers/revise_clip";
import { handleScoutReels } from "../src/pipeline/handlers/scout_reels";
import { configureLlm } from "../src/pipeline/llm";
import { FakeSupabase, seedHotel } from "./helpers/fake-supabase";
import { job, makeCtx } from "./helpers/ctx";
import { quiet } from "./helpers/quiet";

let db: FakeSupabase;
let bridge: MockBridge;
beforeEach(() => {
  quiet();
  configureLlm({ mode: "replay", apiKey: null, replay: new Map() }); // no fixtures -> deterministic synthetic outputs
  db = new FakeSupabase();
  bridge = createMockBridge();
});

const hotelOf = (id: string) => db.table("hotels").find((h) => h.id === id)!;

/** Run every queued job of `type` through its handler (marks them done). */
async function drain(type: string, handler: (j: never, c: never) => Promise<void>) {
  for (const j of db.jobs(type).filter((x) => x.status === "queued")) {
    j.status = "running";
    await handler(job(type as never, j.payload, j.id) as never, makeCtx(db, bridge) as never);
    j.status = "done";
  }
}

describe("find_account", () => {
  it("search -> Finder (synthetic: first candidate) -> profile check -> listing + list_reels job", async () => {
    const h = seedHotel(db, { ig_hint: null });
    const ctx = makeCtx(db, bridge);
    await handleFindAccount(job("find_account", { hotelId: h.id }), ctx);
    expect(bridge.calls.map((c) => c.kind)).toEqual(["web.findInstagram", "ig.search", "ig.profile"]);
    expect(hotelOf(h.id)).toMatchObject({ ig_handle: "hotelmisingapore", ig_account_type: "hotel", status: "listing", ig_source: "search" });
    expect(db.jobs("list_reels")[0]).toMatchObject({ payload: { hotelId: h.id, handle: "hotelmisingapore", limit: 60 }, dedupe_key: expect.stringMatching(`^list_reels:${h.id}:`) });
    const llm = ctx.events.find((e) => e.kind === "llm_call")!.data as Record<string, unknown>;
    expect(llm).toMatchObject({ agent: "finder", model: "claude-haiku-5-5", costUsd: 0, replay: true });
    expect(ctx.events.filter((e) => e.kind === "hotel_status").map((e) => (e.data as { to: string }).to)).toEqual(["finding", "listing"]);
  });

  it("account missing on IG -> not_found, no list job", async () => {
    bridge = createMockBridge({ missingAccounts: ["hotelmi", "hotelmisingapore"] });
    const h = seedHotel(db);
    await handleFindAccount(job("find_account", { hotelId: h.id }), makeCtx(db, bridge));
    expect(hotelOf(h.id)).toMatchObject({ status: "not_found", verdict: "not_found", ig_account_type: "none" });
    expect(db.jobs("list_reels")).toHaveLength(0);
  });

  it("Instagram linked on the hotel's website is used (no Instagram search)", async () => {
    const site = { website: "https://www.hotelmi.com/", fromWebsite: ["hotelmi"], fromGoogle: [], detail: "x" };
    const orig = bridge.call.bind(bridge);
    bridge.call = (async (req: { kind: string }) => (req.kind === "web.findInstagram" ? { ok: true, result: site } : orig(req as never))) as typeof bridge.call;
    const h = seedHotel(db, { ig_hint: null });
    await handleFindAccount(job("find_account", { hotelId: h.id }), makeCtx(db, bridge));
    expect(hotelOf(h.id)).toMatchObject({ ig_handle: "hotelmi", ig_account_type: "hotel", status: "listing", ig_source: "website https://www.hotelmi.com/" });
  });

  it("account given as a link: profile check only, no search", async () => {
    const h = seedHotel(db, { ig_hint: "https://www.instagram.com/hotelmi/?hl=en" });
    await handleFindAccount(job("find_account", { hotelId: h.id }), makeCtx(db, bridge));
    expect(bridge.calls.map((c) => c.kind)).toEqual(["ig.profile"]);
    expect(hotelOf(h.id)).toMatchObject({ ig_handle: "hotelmi", status: "listing" });
  });

  it("search broken -> not_found at once (user is asked), no retry", async () => {
    bridge.failNext("ig.search", "PARSE_FAILED", 2);
    const h = seedHotel(db, { ig_hint: null });
    await handleFindAccount(job("find_account", { hotelId: h.id }), makeCtx(db, bridge));
    expect(hotelOf(h.id)).toMatchObject({ status: "not_found", ig_handle: null });
  });

  it("known account skips IG and Finder", async () => {
    const h = seedHotel(db, { ig_handle: "hotelmi", ig_account_type: "hotel", status: "finding" });
    await handleFindAccount(job("find_account", { hotelId: h.id }), makeCtx(db, bridge));
    expect(bridge.calls).toHaveLength(0);
    expect(hotelOf(h.id).status).toBe("listing");
  });
});

describe("pipeline chain with the mock bridge", () => {
  it("list -> scout -> download -> inspect/cut -> QC approve -> export", async () => {
    const h = seedHotel(db, { ig_handle: "hotelmi", ig_account_type: "hotel", status: "listing" });
    db.enqueue("list_reels", { hotelId: h.id, handle: "hotelmi", limit: 60 });

    await drain("list_reels", handleListReels as never);
    const reels = db.table("reels");
    expect(reels.length).toBeGreaterThan(10);
    expect(reels.every((r) => r.cover_url?.startsWith("https://"))).toBe(true);
    expect(hotelOf(h.id).status).toBe("scouting");

    await drain("scout_reels", handleScoutReels as never);
    expect(bridge.calls.filter((c) => c.kind === "ig.coverSheet").length).toBe(Math.ceil(reels.length / 20));
    expect(reels.every((r) => r.scouted_at)).toBe(true);
    const hotel = hotelOf(h.id);
    expect(["sourcing", "skipped"]).toContain(hotel.status);
    expect(hotel).toMatchObject({ status: "sourcing", verdict: "go" }); // synthetic scout over the hotelmi listing
    const downloads = db.jobs("download_reel");
    expect(downloads.length).toBe(reels.filter((r) => r.picked).length);

    await drain("download_reel", handleDownloadReel as never);
    expect(reels.filter((r) => r.picked).every((r) => r.raw_local)).toBe(true);
    expect(db.jobs("inspect_and_cut").length).toBe(downloads.length);

    await drain("inspect_and_cut", handleInspectAndCut as never);
    const clips = db.table("clips");
    expect(clips.length).toBe(downloads.length);
    for (const c of clips) {
      expect(c).toMatchObject({ qc_status: "pending", width: 720, height: 1280 });
      expect(c.local_name).toBe(`${c.id}_v1.mp4`);
      expect(c.id).toBe(await clipIdFor(h.id, c.category, c.slot, c.version));
      expect(c.poster_b64.length).toBeGreaterThan(100);
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(hotelOf(h.id).status).toBe("reviewing");

    for (const c of clips) c.qc_status = "approved";
    db.enqueue("export_hotel", { hotelId: h.id });
    await drain("export_hotel", handleExportHotel as never);
    const exp = bridge.calls.find((c) => c.kind === "hotel.export")!;
    expect(exp).toMatchObject({ folderName: "H020 - Hotel Mi Singapore" });
    if (exp.kind !== "hotel.export") throw new Error();
    expect(exp.files.length).toBe(clips.length);
    expect(exp.files[0]!.to).toMatch(/^Hotel Mi Singapore_[A-Za-z]+_01\.mp4$/);
    expect(exp.csv.split("\n")[0]).toBe("hotel_id,hotel_name,city,country,file_name,reel_url,category,right_hotel,ig_handle,video_match,rating,notes,exported_at");
    expect(exp.csv.trim().split("\n")).toHaveLength(clips.length + 1); // one row per clip
    expect(bridge.calls.some((c) => c.kind === "hotel.cleanupRaw")).toBe(true);
    expect(db.table("reels").every((r) => !r.raw_local)).toBe(true);
    expect(hotelOf(h.id).status).toBe("exported");
    expect(db.table("events").some((e) => e.kind === "export_done")).toBe(true);
  });
});

describe("clip handlers", () => {
  async function setup(opts: { downloaded?: boolean; code?: string } = {}) {
    const h = seedHotel(db, { ig_handle: "hotelmi", ig_account_type: "hotel", status: "sourcing" });
    const code = opts.code ?? "FXQlivqRf96";
    const reel = db.defaults("reels", { hotel_id: h.id, ig_code: code, ig_url: `https://www.instagram.com/reel/${code}/`, caption: "x", duration_s: 12, scout_category: "Views", picked: true, raw_local: true });
    const backup = db.defaults("reels", { hotel_id: h.id, ig_code: "FXbackup01", ig_url: "https://www.instagram.com/reel/FXbackup01/", caption: "y", duration_s: 10, scout_category: "Views", picked: false });
    db.table("reels").push(reel, backup);
    if (opts.downloaded !== false) await bridge.call({ kind: "reel.download", hotelId: h.id, code });
    bridge.calls.length = 0;
    return { h, reel, backup };
  }

  it("inspect_and_cut: local hard reject -> rejected clip + replacement download, no LLM call", async () => {
    bridge = createMockBridge({ hardRejectCodes: ["FXQlivqRf96"] });
    const { h, reel, backup } = await setup();
    const ctx = makeCtx(db, bridge);
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), ctx);
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "rejected", issues: ["dark"], remark: "auto: local_checks" });
    expect(reel.discarded).toBe(true);
    expect(db.jobs("download_reel")[0]!.payload).toMatchObject({ reelId: backup.id, slot: 1, version: 2 });
    expect(ctx.events.some((e) => e.kind === "llm_call")).toBe(false);
    expect(bridge.calls.map((c) => c.kind)).toEqual(["reel.inspect"]);
  });

  it("inspect_and_cut: raw not on this computer (reassigned) -> downloaded inline, then cut", async () => {
    const { h, reel } = await setup({ downloaded: false });
    reel.raw_local = false;
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), makeCtx(db, bridge));
    expect(bridge.calls.map((c) => c.kind)).toEqual(["reel.inspect", "reel.download", "reel.inspect", "clip.cut"]);
    expect(reel.raw_local).toBe(true);
    expect(db.calls("web_ig_take_budget")).toHaveLength(1);
    expect(db.jobs("download_reel")).toHaveLength(0);
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "pending", version: 1 });
  });

  it("inspect_and_cut: raw missing while Instagram is not usable -> retry later without using an attempt", async () => {
    const { h, reel } = await setup({ downloaded: false });
    const ctx = { ...makeCtx(db, bridge), igReady: () => false };
    const run = handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), ctx);
    await expect(run).rejects.toMatchObject({ name: "RetryableError", keepAttempt: true });
    expect(bridge.calls.map((c) => c.kind)).toEqual(["reel.inspect"]);
  });

  it("inspect_and_cut: raw missing and reel gone on IG -> rejected clip + next reel", async () => {
    const { h, reel, backup } = await setup({ downloaded: false });
    bridge.failNext("reel.download", "IG_NOT_FOUND");
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), makeCtx(db, bridge));
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "rejected", remark: "auto: download_not_found" });
    expect(db.jobs("download_reel")[0]!.payload).toMatchObject({ reelId: backup.id, version: 2 });
  });

  it("inspect_and_cut: SPEC_FAILED -> rejected low_quality + replace", async () => {
    const { h, reel } = await setup();
    bridge.failNext("clip.cut", { code: "SPEC_FAILED", message: "too big", retryable: false });
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), makeCtx(db, bridge));
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "rejected", issues: ["low_quality"] });
    expect(db.jobs("download_reel")).toHaveLength(1);
  });

  it("inspect_and_cut: clip.cut ok but spec.pass=false -> rejected low_quality + next reel", async () => {
    const { h, reel, backup } = await setup();
    const inner = bridge.call.bind(bridge);
    const wrapped = {
      ...bridge,
      call: (async (req: Parameters<MockBridge["call"]>[0]) => {
        const r = await inner(req);
        if (req.kind === "clip.cut" && r.ok) return { ok: true, result: { ...(r.result as object), spec: { pass: false, failures: ["below 720x1280"] } } };
        return r;
      }) as MockBridge["call"],
    };
    await handleInspectAndCut(job("inspect_and_cut", { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 }), makeCtx(db, wrapped));
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "rejected", issues: ["low_quality"], remark: "auto: spec_failed: below 720x1280" });
    expect(reel).toMatchObject({ discarded: true, discard_reason: "spec_failed: below 720x1280" });
    expect(db.jobs("download_reel")[0]!.payload).toMatchObject({ reelId: backup.id, version: 2 });
  });

  it("inspect_and_cut retry: existing clip is not cut again", async () => {
    const { h, reel } = await setup();
    const p = { hotelId: h.id, reelId: reel.id, category: "Views", slot: 1, version: 1 };
    await handleInspectAndCut(job("inspect_and_cut", p), makeCtx(db, bridge));
    bridge.calls.length = 0;
    await handleInspectAndCut(job("inspect_and_cut", p), makeCtx(db, bridge));
    expect(bridge.calls).toHaveLength(0);
    expect(db.table("clips")).toHaveLength(1);
  });

  it("download_reel: IG_NOT_FOUND -> rejected clip + next reel", async () => {
    const { h, reel, backup } = await setup({ downloaded: false });
    bridge.failNext("reel.download", "IG_NOT_FOUND");
    await handleDownloadReel(job("download_reel", { hotelId: h.id, reelId: reel.id, igCode: "FXQlivqRf96", category: "Views", slot: 1, version: 1 }), makeCtx(db, bridge));
    expect(db.table("clips")[0]).toMatchObject({ qc_status: "rejected", remark: "auto: download_not_found" });
    expect(db.jobs("download_reel")[0]!.payload).toMatchObject({ reelId: backup.id, version: 2 });
  });

  it("revise_clip: Reviser (synthetic: trims 1 s each end) -> clip.cut v2 -> new pending row", async () => {
    const { h, reel } = await setup({ code: "FXtestreel1" }); // not in listings -> mock duration 8..19 s
    bridge.calls.length = 0;
    const clipId = await clipIdFor(h.id, "Views", 1, 1);
    db.table("clips").push(db.defaults("clips", { id: clipId, hotel_id: h.id, reel_id: reel.id, category: "Views", slot: 1, version: 1, cuts: [{ start: 0.5, end: 7.5 }], issues: [], qc_status: "needs_editing", local_name: `${clipId}_v1.mp4` }));
    const ctx = makeCtx(db, bridge);
    await handleReviseClip(job("revise_clip", { hotelId: h.id, clipId, remark: "cut the start" }), ctx);
    const v2 = db.table("clips").find((c) => c.version === 2)!;
    expect(v2).toMatchObject({ qc_status: "pending", cuts: [{ start: 1.5, end: 6.5 }], slot: 1, reel_id: reel.id });
    expect(v2.id).toBe(await clipIdFor(h.id, "Views", 1, 2));
    const cut = bridge.calls.find((c) => c.kind === "clip.cut");
    expect(cut).toMatchObject({ version: 2, segments: [{ startS: 1.5, endS: 6.5 }] });
    expect(ctx.events.find((e) => e.kind === "llm_call")!.data).toMatchObject({ agent: "reviser", model: "claude-sonnet-5-5" });
  });

  it("revise_clip on the new owner's computer: raw missing -> downloaded inline, v2 cut (no failure)", async () => {
    const { h, reel } = await setup({ code: "FXtestreel1", downloaded: false });
    reel.raw_local = false;
    const clipId = await clipIdFor(h.id, "Views", 1, 1);
    db.table("clips").push(db.defaults("clips", { id: clipId, hotel_id: h.id, reel_id: reel.id, category: "Views", slot: 1, version: 1, cuts: [{ start: 0.5, end: 7.5 }], issues: [], qc_status: "needs_editing", local_name: null }));
    await handleReviseClip(job("revise_clip", { hotelId: h.id, clipId, remark: "cut the start" }), makeCtx(db, bridge));
    expect(bridge.calls.map((c) => c.kind)).toEqual(["reel.inspect", "reel.download", "reel.inspect", "clip.cut"]);
    expect(db.table("clips").find((c) => c.version === 2)).toMatchObject({ qc_status: "pending", reel_id: reel.id });
  });

  it("export_hotel: only approved current versions; no approved clips -> FatalError", async () => {
    const { h, reel } = await setup();
    await expect(handleExportHotel(job("export_hotel", { hotelId: h.id }), makeCtx(db, bridge))).rejects.toThrow(/no approved clips/);
    db.table("clips").push(
      db.defaults("clips", { hotel_id: h.id, reel_id: reel.id, category: "Views", slot: 1, version: 1, qc_status: "approved", local_name: "a_v1.mp4" }),
      db.defaults("clips", { hotel_id: h.id, reel_id: reel.id, category: "Views", slot: 1, version: 2, qc_status: "pending", local_name: "a_v2.mp4" }),
      db.defaults("clips", { hotel_id: h.id, reel_id: reel.id, category: "Rooms", slot: 1, version: 1, qc_status: "approved", local_name: "b_v1.mp4" }),
    );
    bridge.clipFiles.add(`${h.id}/b_v1.mp4`);
    await handleExportHotel(job("export_hotel", { hotelId: h.id }), makeCtx(db, bridge));
    const exp = bridge.calls.find((c) => c.kind === "hotel.export");
    if (exp?.kind !== "hotel.export") throw new Error("no export call");
    expect(exp.files).toEqual([{ from: "b_v1.mp4", to: "Hotel Mi Singapore_Rooms_01.mp4" }]);
  });

  it("export_hotel after a reassign: approved clips not on this computer are re-cut (same id/version/cuts) first", async () => {
    const { h, reel } = await setup({ downloaded: false });
    reel.raw_local = false;
    const id1 = await clipIdFor(h.id, "Views", 1, 1);
    const id2 = await clipIdFor(h.id, "Rooms", 1, 1);
    db.table("clips").push(
      db.defaults("clips", { id: id1, hotel_id: h.id, reel_id: reel.id, category: "Views", slot: 1, version: 1, cuts: [{ start: 1, end: 6 }], qc_status: "approved", local_name: null }),
      // local_name still set but the file is not in this folder (e.g. deleted): re-cut too
      db.defaults("clips", { id: id2, hotel_id: h.id, reel_id: reel.id, category: "Rooms", slot: 1, version: 1, cuts: [{ start: 2, end: 5 }], qc_status: "approved", local_name: `${id2}_v1.mp4`, sha256: "old" }),
    );
    await handleExportHotel(job("export_hotel", { hotelId: h.id }), makeCtx(db, bridge));
    const cuts = bridge.calls.filter((c) => c.kind === "clip.cut");
    expect(cuts).toHaveLength(2);
    expect(cuts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clipId: id1, version: 1, segments: [{ startS: 1, endS: 6 }] }),
        expect.objectContaining({ clipId: id2, version: 1, segments: [{ startS: 2, endS: 5 }] }),
      ]),
    );
    expect(bridge.calls.filter((c) => c.kind === "reel.download")).toHaveLength(1);
    expect(db.table("clips")).toHaveLength(2); // no new versions
    const rows = db.table("clips");
    expect(rows.find((c) => c.id === id1)).toMatchObject({ local_name: `${id1}_v1.mp4`, qc_status: "approved" });
    expect(rows.find((c) => c.id === id2)!.sha256).not.toBe("old");
    const exp = bridge.calls.find((c) => c.kind === "hotel.export");
    if (exp?.kind !== "hotel.export") throw new Error("no export call");
    expect(exp.files.map((f) => f.from).sort()).toEqual([`${id1}_v1.mp4`, `${id2}_v1.mp4`].sort());
    expect(hotelOf(h.id).status).toBe("exported");
  });
});
