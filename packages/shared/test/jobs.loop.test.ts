import { afterEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import pino from "pino";
import {
  FatalError,
  RetryableError,
  backoffSeconds,
  classifyError,
  runJobLoop,
  type Db,
  type JobHandler,
} from "../src/jobs/index";

const HOTEL = "11111111-1111-4111-8111-111111111111";
const silent = pino({ level: "silent" });

type Call = { kind: "rpc" | "from"; name: string; args?: unknown; op?: string };

/** Minimal fake of the supabase-js surface the loop uses. Jobs are served from `queue` by claim_job. */
function fakeDb(queue: Array<Record<string, unknown>>) {
  const calls: Call[] = [];
  const result = (data: unknown) => {
    const p = Promise.resolve({ data, error: null });
    return Object.assign(p, { maybeSingle: () => Promise.resolve({ data, error: null }) });
  };
  const builder = (name: string) => {
    const chain: Record<string, unknown> = {};
    const terminal = (op: string, args?: unknown) => {
      calls.push({ kind: "from", name, op, args });
      const p = Promise.resolve({ data: null, error: null });
      return Object.assign(p, { eq: () => Object.assign(Promise.resolve({ data: null, error: null }), { eq: () => Promise.resolve({ data: null, error: null }) }) });
    };
    chain.upsert = (a: unknown) => terminal("upsert", a);
    chain.update = (a: unknown) => terminal("update", a);
    chain.insert = (a: unknown) => terminal("insert", a);
    return chain;
  };
  const db = {
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ kind: "rpc", name, args });
      if (name === "claim_job") return result(queue.shift() ?? null);
      if (name === "complete_job" || name === "fail_job") return result({ id: args.p_id });
      if (name === "touch_job") return result(true);
      if (name === "requeue_stale_jobs") return result(0);
      return result(null);
    },
    from: (name: string) => builder(name),
  };
  return { db: db as unknown as Db, calls };
}

const job = (over: Record<string, unknown> = {}) => ({
  id: "job-1",
  type: "scout_reels",
  runner: "cloud",
  payload: { hotelId: HOTEL },
  hotel_id: HOTEL,
  attempts: 1,
  max_attempts: 3,
  ...over,
});

async function runUntilIdle(queue: Array<Record<string, unknown>>, handler: JobHandler, extra: object = {}) {
  const { db, calls } = fakeDb(queue);
  const ac = new AbortController();
  const done = runJobLoop({
    runner: "cloud",
    workerId: "w1",
    handlers: { scout_reels: handler },
    supabase: db,
    log: silent,
    pollMs: 5,
    handleSignals: false,
    signal: ac.signal,
    ...extra,
  });
  await vi.waitFor(() => expect(queue.length).toBe(0));
  await vi.waitFor(() => expect(calls.some((c) => c.name === "complete_job" || c.name === "fail_job")).toBe(true));
  ac.abort();
  await done;
  return calls;
}

describe("classifyError", () => {
  it("fatal and zod errors are not retried", () => {
    expect(classifyError(new FatalError("x"), 1).retry).toBe(false);
    expect(classifyError(new ZodError([]), 1).retry).toBe(false);
  });
  it("retryable and unknown errors back off 30s * 2^(attempts-1)", () => {
    expect(classifyError(new RetryableError("x"), 1)).toEqual({ retry: true, delayS: 30 });
    expect(classifyError(new Error("boom"), 2)).toEqual({ retry: true, delayS: 60 });
    expect(classifyError("weird", 3)).toEqual({ retry: true, delayS: 120 });
    expect(classifyError(new RetryableError("x", { delayS: 10800 }), 1)).toEqual({ retry: true, delayS: 10800 });
    expect(backoffSeconds(20)).toBe(3600);
  });
  it("keepAttempt (IG breaker / budget) is passed through", () => {
    expect(classifyError(new RetryableError("x", { delayS: 60, keepAttempt: true }), 3)).toEqual({ retry: true, delayS: 60, keepAttempt: true });
    expect(classifyError(new RetryableError("x", { keepAttempt: true }), 1)).toEqual({ retry: true, delayS: 30, keepAttempt: true });
  });
});

describe("runJobLoop", () => {
  afterEach(() => vi.useRealTimers());

  it("runs the handler with a parsed job and completes it", async () => {
    const seen: unknown[] = [];
    const calls = await runUntilIdle([job()], async (j, ctx) => {
      seen.push(j);
      await ctx.emit("custom", { a: 1 });
    });
    expect(seen[0]).toMatchObject({ id: "job-1", type: "scout_reels", payload: { hotelId: HOTEL }, attempts: 1 });
    expect(calls.find((c) => c.name === "complete_job")?.args).toEqual({ p_id: "job-1", p_worker: "w1" });
    const ev = calls.find((c) => c.name === "events");
    expect(ev?.args).toMatchObject({ entity: "job", entity_id: "job-1", hotel_id: HOTEL, kind: "custom" });
    expect(calls.find((c) => c.name === "runners" && c.op === "upsert")?.args).toMatchObject({ id: "w1", kind: "cloud" });
  });

  it("RetryableError -> fail_job with retry and backoff", async () => {
    const calls = await runUntilIdle([job({ attempts: 2 })], async () => {
      throw new RetryableError("try later");
    });
    expect(calls.find((c) => c.name === "fail_job")?.args).toMatchObject({
      p_id: "job-1", p_worker: "w1", p_retry: true, p_retry_delay_seconds: 60, p_keep_attempt: false,
    });
  });

  it("RetryableError keepAttempt -> fail_job p_keep_attempt", async () => {
    const calls = await runUntilIdle([job({ attempts: 3 })], async () => {
      throw new RetryableError("breaker", { delayS: 10800, keepAttempt: true });
    });
    expect(calls.find((c) => c.name === "fail_job")?.args).toMatchObject({ p_retry: true, p_retry_delay_seconds: 10800, p_keep_attempt: true });
  });

  it("FatalError -> fail_job without retry", async () => {
    const calls = await runUntilIdle([job()], async () => {
      throw new FatalError("nope");
    });
    expect(calls.find((c) => c.name === "fail_job")?.args).toMatchObject({ p_retry: false });
  });

  it("invalid payload fails without retry and never calls the handler", async () => {
    const handler = vi.fn(async () => {});
    const calls = await runUntilIdle([job({ payload: { hotelId: "not-a-uuid" } })], handler);
    expect(handler).not.toHaveBeenCalled();
    expect(calls.find((c) => c.name === "fail_job")?.args).toMatchObject({ p_retry: false });
  });

  it("missing handler fails without retry", async () => {
    const calls = await runUntilIdle([job({ type: "export_hotel" })], async () => {});
    expect(calls.find((c) => c.name === "fail_job")?.args).toMatchObject({ p_retry: false });
  });

  it("beforeClaim=false skips claiming", async () => {
    const { db, calls } = fakeDb([job()]);
    const ac = new AbortController();
    const gate = vi.fn(async () => false);
    const done = runJobLoop({ runner: "cloud", workerId: "w1", handlers: {}, supabase: db, log: silent, pollMs: 2, handleSignals: false, signal: ac.signal, beforeClaim: gate });
    await vi.waitFor(() => expect(gate.mock.calls.length).toBeGreaterThan(2));
    ac.abort();
    await done;
    expect(calls.some((c) => c.name === "claim_job")).toBe(false);
  });

  it("shutdown during a job finishes the job, then stops polling", async () => {
    const { db, calls } = fakeDb([job(), job({ id: "job-2" })]);
    const ac = new AbortController();
    let release!: () => void;
    const started = new Promise<void>((r) => {
      const handler: JobHandler = async () => {
        r();
        await new Promise<void>((res) => (release = res));
      };
      void runJobLoop({ runner: "cloud", workerId: "w1", handlers: { scout_reels: handler }, supabase: db, log: silent, pollMs: 2, handleSignals: false, signal: ac.signal }).then(() => calls.push({ kind: "from", name: "__stopped" }));
    });
    await started;
    ac.abort();
    release();
    await vi.waitFor(() => expect(calls.some((c) => c.name === "__stopped")).toBe(true));
    expect(calls.filter((c) => c.name === "complete_job")).toHaveLength(1);
    expect(calls.filter((c) => c.name === "claim_job")).toHaveLength(1);
    expect(calls.find((c) => c.name === "runners" && c.op === "update" && (c.args as { status?: string }).status === "offline")).toBeTruthy();
  });

  it("SIGTERM stops the loop", async () => {
    const { db } = fakeDb([]);
    const done = runJobLoop({ runner: "cloud", workerId: "w1", handlers: {}, supabase: db, log: silent, pollMs: 50 });
    await new Promise((r) => setTimeout(r, 10));
    process.emit("SIGTERM", "SIGTERM");
    await done;
    expect(process.listenerCount("SIGTERM")).toBe(0);
  });

  it("heartbeats touch_job every 30 s while a job runs, runners every 15 s, sweeps every 60 s", async () => {
    vi.useFakeTimers();
    const { db, calls } = fakeDb([job()]);
    const ac = new AbortController();
    let release!: () => void;
    let started = false;
    const handler: JobHandler = async () => {
      started = true;
      await new Promise<void>((res) => (release = res));
    };
    const done = runJobLoop({ runner: "cloud", workerId: "w1", handlers: { scout_reels: handler }, supabase: db, log: silent, pollMs: 1000, handleSignals: false, signal: ac.signal });
    await vi.waitFor(() => expect(started).toBe(true));
    const count = (pred: (c: Call) => boolean) => calls.filter(pred).length;
    const touches = () => count((c) => c.name === "touch_job");
    const beats = () => count((c) => c.name === "runners" && c.op === "upsert");
    const sweeps = () => count((c) => c.name === "requeue_stale_jobs");
    expect(touches()).toBe(0);
    expect(beats()).toBe(1);
    expect(sweeps()).toBe(1);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(touches()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(touches()).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(touches()).toBe(2);
    expect(beats()).toBe(1 + 4);
    expect(sweeps()).toBe(2);
    expect(calls.find((c) => c.name === "touch_job")?.args).toEqual({ p_id: "job-1", p_worker: "w1" });
    release();
    await vi.advanceTimersByTimeAsync(0);
    const after = touches();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(touches()).toBe(after); // lease heartbeat stops after the job
    ac.abort();
    await vi.advanceTimersByTimeAsync(0);
    await done;
  });
});
