import { beforeEach, describe, expect, it } from "vitest";
import { createMockBridge } from "../src/lib/bridge-mock";
import { BREAKER_MS, claimableTypes, readinessState, secondsToUtcMidnight, type Readiness } from "../src/pipeline/breaker";
import { igCall } from "../src/pipeline/bridge-call";
import { RetryableError } from "../src/pipeline/errors";
import { FakeSupabase } from "./helpers/fake-supabase";
import { makeCtx } from "./helpers/ctx";
import { quiet } from "./helpers/quiet";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const ok: Readiness = { extension: true, folderReady: true, igLoggedIn: true, igPausedUntil: 0 };

describe("claimable types / status", () => {
  it("all types when ready", () => {
    expect(claimableTypes(ok, NOW)).toHaveLength(7);
    expect(readinessState(ok, NOW)).toBe("running");
  });
  it("nothing without the extension", () => {
    expect(claimableTypes({ ...ok, extension: false }, NOW)).toEqual([]);
    expect(readinessState({ ...ok, extension: false }, NOW)).toBe("no-extension");
  });
  it("IG paused or logged out: no IG types", () => {
    for (const r of [{ ...ok, igPausedUntil: NOW + 1000 }, { ...ok, igLoggedIn: false }]) {
      expect(claimableTypes(r, NOW)).toEqual(["scout_reels", "inspect_and_cut", "revise_clip", "export_hotel"]);
      expect(readinessState(r, NOW)).toBe("paused-ig");
    }
    expect(claimableTypes({ ...ok, igLoggedIn: null }, NOW)).toHaveLength(7); // unknown = usable
    expect(claimableTypes({ ...ok, igPausedUntil: NOW - 1 }, NOW)).toHaveLength(7); // expired pause
  });
  it("no folder: everything except export", () => {
    expect(claimableTypes({ ...ok, folderReady: false }, NOW)).toEqual(["find_account", "list_reels", "scout_reels", "download_reel", "inspect_and_cut", "revise_clip"]);
    expect(readinessState({ ...ok, folderReady: false }, NOW)).toBe("running");
  });
  it("budget pause lasts until UTC midnight", () => {
    expect(secondsToUtcMidnight(NOW)).toBe(12 * 3600);
  });
});

describe("igCall breaker + budget", () => {
  beforeEach(quiet);

  it("IG_CHALLENGE trips the breaker: web_ig_pause 3 h, local pause, keep-attempt retry", async () => {
    const db = new FakeSupabase();
    const bridge = createMockBridge();
    bridge.failNext("ig.search", "IG_CHALLENGE");
    const ctx = makeCtx(db, bridge);
    const t = Date.now();
    const err = await igCall(ctx, { kind: "ig.search", query: "hotel mi" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryableError);
    expect((err as RetryableError).keepAttempt).toBe(true);
    expect((err as RetryableError).delayS).toBeGreaterThan(BREAKER_MS / 1000 - 5);
    const pause = db.calls("web_ig_pause");
    expect(pause).toHaveLength(1);
    expect(pause[0].p_status).toBe("challenge");
    expect(Date.parse(pause[0].p_until) - t).toBeGreaterThanOrEqual(BREAKER_MS - 1000);
    expect(ctx.ig.pausedUntil).toBeGreaterThan(t + BREAKER_MS - 1000);
    expect(ctx.ig.reason).toBe("challenge");
  });

  it("IG_RATE_LIMITED honours a longer retryAfterS", async () => {
    const db = new FakeSupabase();
    const bridge = createMockBridge();
    bridge.failNext("ig.listReels", { code: "IG_RATE_LIMITED", message: "429", retryable: true, retryAfterS: 5 * 3600 });
    const ctx = makeCtx(db, bridge);
    await expect(igCall(ctx, { kind: "ig.listReels", username: "hotelmi", limit: 5 })).rejects.toBeInstanceOf(RetryableError);
    expect(db.calls("web_ig_pause")[0].p_status).toBe("rate_limited");
    expect(ctx.ig.pausedUntil - Date.now()).toBeGreaterThan(5 * 3600 * 1000 - 5000);
  });

  it("budget exhausted: no bridge call, local pause, keep-attempt retry", async () => {
    const db = new FakeSupabase();
    db.budgetLeft = 0;
    const bridge = createMockBridge();
    const ctx = makeCtx(db, bridge);
    const err = await igCall(ctx, { kind: "ig.search", query: "x" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RetryableError);
    expect((err as RetryableError).keepAttempt).toBe(true);
    expect(bridge.calls).toHaveLength(0);
    expect(ctx.ig.reason).toBe("budget");
  });

  it("each IG page action takes one budget unit", async () => {
    const db = new FakeSupabase();
    db.budgetLeft = 2;
    const ctx = makeCtx(db, createMockBridge());
    await igCall(ctx, { kind: "ig.search", query: "hotel mi" });
    await igCall(ctx, { kind: "ig.profile", username: "hotelmi" });
    expect(db.budgetLeft).toBe(0);
    expect(db.calls("web_ig_take_budget")).toEqual([{ p_worker: ctx.workerId, p_n: 1 }, { p_worker: ctx.workerId, p_n: 1 }]);
  });
});
