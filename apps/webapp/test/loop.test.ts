import { ZodError } from "zod";
import { beforeEach, describe, expect, it } from "vitest";
import { createLogger } from "../src/lib/log";
import { createMockBridge } from "../src/lib/bridge-mock";
import { BridgeCallError, FatalError, RetryableError } from "../src/pipeline/errors";
import { webHandlers } from "../src/pipeline/handlers";
import { configureLlm } from "../src/pipeline/llm";
import { backoffSeconds, classifyError, PipelineRunner, type RunnerDeps } from "../src/pipeline/loop";
import type { JobHandler } from "../src/pipeline/types";
import { FakeSupabase, seedHotel } from "./helpers/fake-supabase";
import { WORKER } from "./helpers/ctx";
import { quiet } from "./helpers/quiet";

let db: FakeSupabase;
beforeEach(() => {
  quiet();
  configureLlm({ mode: "replay", apiKey: null, replay: new Map() });
  db = new FakeSupabase();
});

function runner(handlers: RunnerDeps["handlers"], bridge = createMockBridge()) {
  return new PipelineRunner({ supabase: db as never, bridge, userId: "user-1", workerId: WORKER, log: createLogger("test"), handlers, appVersion: "0.1.0" });
}

describe("classifyError", () => {
  it("maps errors to retry decisions", () => {
    expect(classifyError(new FatalError("x"), 1)).toEqual({ retry: false, delayS: 0 });
    expect(classifyError(new ZodError([]), 1).retry).toBe(false);
    expect(classifyError(new RetryableError("x"), 2)).toEqual({ retry: true, delayS: 60 });
    expect(classifyError(new RetryableError("x", { delayS: 10800, keepAttempt: true }), 1)).toEqual({ retry: true, delayS: 10800, keepAttempt: true });
    expect(classifyError(new BridgeCallError("clip.cut", "MEDIA_UNSUPPORTED", "no h264", false), 1).retry).toBe(false);
    expect(classifyError(new BridgeCallError("reel.download", "NO_FOLDER", "x", true), 1)).toEqual({ retry: true, delayS: 60, keepAttempt: true });
    expect(classifyError(new BridgeCallError("ig.search", "INTERNAL", "x", true, 5), 1)).toEqual({ retry: true, delayS: 5 });
    expect(classifyError(new Error("boom"), 3)).toEqual({ retry: true, delayS: 120 });
    expect(backoffSeconds(20)).toBe(3600);
  });
});

describe("PipelineRunner", () => {
  it("happy path: hello -> claim allowed types -> handler -> web_complete_job; status counts", async () => {
    const h = seedHotel(db);
    const j = db.enqueue("find_account", { hotelId: h.id }, `find_account:${h.id}`);
    const r = runner(webHandlers);
    await r.heartbeat();
    expect(await r.tick()).toBe(true);
    expect(db.calls("web_claim_job")[0]).toEqual({ p_worker: WORKER, p_types: expect.arrayContaining(["find_account", "list_reels", "export_hotel"]) });
    expect(j.status).toBe("done");
    expect(db.calls("web_complete_job")).toEqual([{ p_id: j.id, p_worker: WORKER }]);
    expect(db.jobs("list_reels")).toHaveLength(1);
    expect(r.snapshot()).toMatchObject({ state: "running", counts: { done: 1, failed: 0, retried: 0 }, current: null });
    expect(db.table("events").some((e) => e.kind === "llm_call" && e.entity === "job" && e.entity_id === j.id)).toBe(true);
    expect(await r.tick()).toBe(true); // list_reels
    expect(db.jobs("scout_reels")).toHaveLength(1);
  });

  it("retryable failure -> web_fail_job with backoff; final attempt -> failed", async () => {
    const h = seedHotel(db);
    const j = db.enqueue("scout_reels", { hotelId: h.id });
    let n = 0;
    const flaky: JobHandler = async () => {
      n++;
      throw new Error("network down");
    };
    const r = runner({ scout_reels: flaky });
    for (let i = 0; i < 3; i++) await r.tick();
    expect(n).toBe(3);
    const fails = db.calls("web_fail_job");
    expect(fails.map((f) => f.p_retry_delay_seconds)).toEqual([30, 60, 120]);
    expect(fails[0]).toMatchObject({ p_id: j.id, p_worker: WORKER, p_retry: true, p_permanent: false, p_keep_attempt: false });
    expect(fails[0].p_error).toMatch(/network down/);
    expect(j.status).toBe("failed");
    expect(r.counts).toEqual({ done: 0, failed: 1, retried: 2 });
  });

  it("fatal error / bad payload -> permanent failure, no retry", async () => {
    const h = seedHotel(db);
    db.enqueue("scout_reels", { hotelId: h.id });
    const bad = db.enqueue("export_hotel", { hotelId: "not-a-uuid" });
    const r = runner({ scout_reels: async () => { throw new FatalError("nope"); }, export_hotel: async () => {} });
    await r.tick();
    await r.tick();
    expect(db.calls("web_fail_job").map((f) => [f.p_retry, f.p_permanent])).toEqual([[false, true], [false, true]]);
    expect(bad.status).toBe("failed");
  });

  it("IG breaker during a job: keep-attempt requeue, then IG types are not claimed", async () => {
    const h = seedHotel(db, { ig_hint: null });
    const j = db.enqueue("find_account", { hotelId: h.id });
    const bridge = createMockBridge();
    bridge.failNext("ig.search", { code: "IG_CHALLENGE", message: "checkpoint", retryable: false, retryAfterS: 10800 });
    const r = runner(webHandlers, bridge);
    await r.tick();
    const f = db.calls("web_fail_job")[0];
    expect(f).toMatchObject({ p_retry: true, p_keep_attempt: true });
    expect(f.p_retry_delay_seconds).toBeGreaterThan(10790);
    expect(j).toMatchObject({ status: "queued", attempts: 0 });
    expect(r.snapshot().state).toBe("paused-ig");
    await r.tick();
    expect(db.calls("web_claim_job")[1].p_types).toEqual(["scout_reels", "inspect_and_cut", "revise_clip", "export_hotel"]);
  });

  it("server-side pause from the heartbeat also blocks IG types", async () => {
    db.igPausedUntil = new Date(Date.now() + 60_000).toISOString();
    const r = runner(webHandlers);
    await r.heartbeat();
    await r.tick();
    expect(db.calls("web_claim_job")[0].p_types).not.toContain("list_reels");
  });

  it("no extension -> no claim, status no-extension; no folder -> all but export", async () => {
    const down = { mode: "extension" as const, call: async () => { throw new Error("no ext"); } };
    const r = runner(webHandlers, down as never);
    expect(await r.tick()).toBe(false);
    expect(db.calls("web_claim_job")).toHaveLength(0);
    expect(r.snapshot().state).toBe("no-extension");

    const r2 = runner(webHandlers, createMockBridge({ hello: { folderReady: false } }));
    await r2.tick();
    expect(db.calls("web_claim_job")[0].p_types).not.toContain("export_hotel");
    expect(db.calls("web_claim_job")[0].p_types).toContain("download_reel");
    expect(r2.snapshot().state).toBe("running");
  });

  it("claim RPC error -> status error, cleared on next good claim", async () => {
    db.rpcOverrides.web_claim_job = () => ({ data: null, error: { message: "boom" } });
    const r = runner(webHandlers);
    await r.tick();
    expect(r.snapshot()).toMatchObject({ state: "error", message: "web_claim_job: boom" });
    delete db.rpcOverrides.web_claim_job;
    await r.tick();
    expect(r.snapshot().state).toBe("running");
  });

  it("heartbeat registers the worker with IG status", async () => {
    const r = runner(webHandlers);
    await r.hello();
    await r.heartbeat();
    expect(db.calls("web_worker_heartbeat")[0]).toMatchObject({ p_worker: WORKER, p_ext_version: "0.2.2-mock", p_app_version: "0.1.0", p_ig_status: "ok" });
  });
});
