// Bridge calls from handlers: durationMs logging, error mapping, IG budget + breaker.
import type { BridgeKind, BridgeResult } from "@hsa/ig-bridge";
import { BridgeUnavailableError, type RequestOf } from "../lib/bridge";
import { BridgeCallError, RetryableError } from "./errors";
import { breakerStatus, breakerUntil, isBreakerCode, LOGGED_OUT_RETRY_MS, secondsToUtcMidnight } from "./breaker";
import type { JobCtx } from "./types";

type CallCtx = Pick<JobCtx, "bridge" | "log"> & { signal?: AbortSignal };

/** Clips endpoint page size used by the extension's ig.listReels (apps/extension/src/ig/controller.ts PAGE_SIZE). */
export const IG_PAGE_SIZE = 12;

/**
 * Estimated Instagram requests for one bridge call, charged to the daily budget before the call (review M3).
 * ig.search / ig.profile: 1 (a fallback page load can add one). ig.listReels: profile lookup + one clips page per 12
 * reels = ceil(limit/12) + 1. reel.download: 1 (media info), 0 when the raw file is known to be local (the extension
 * then answers alreadyPresent without touching Instagram; download_reel charges 1 afterwards if it was not).
 * Anything else (covers, media, folder) makes no Instagram page request: 0.
 */
export function igCost(req: { kind: BridgeKind; limit?: number }, opts: { rawLocal?: boolean } = {}): number {
  switch (req.kind) {
    case "ig.search":
    case "ig.profile":
      return 1;
    case "ig.listReels":
      return Math.ceil(Math.max(1, req.limit ?? IG_PAGE_SIZE) / IG_PAGE_SIZE) + 1;
    case "reel.download":
      return opts.rawLocal ? 0 : 1;
    default:
      return 0;
  }
}

/** Thrown when the job lease was lost: the loop neither completes nor fails the job (another worker owns it). */
export class LeaseLostError extends Error {
  override name = "LeaseLostError";
}

export function throwIfLeaseLost(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LeaseLostError("job lease lost; handler aborted");
}

/** Call the extension; ok -> result, error -> BridgeCallError. Extension gone -> RetryableError (60 s). */
export async function callBridge<K extends BridgeKind>(ctx: CallCtx, req: RequestOf<K>): Promise<BridgeResult<K>> {
  throwIfLeaseLost(ctx.signal);
  const t0 = performance.now();
  let resp;
  try {
    resp = await ctx.bridge.call(req);
  } catch (err) {
    const durationMs = Math.round(performance.now() - t0);
    ctx.log.warn({ kind: req.kind, durationMs, err }, "bridge call failed");
    if (err instanceof BridgeUnavailableError) throw new RetryableError(`extension unavailable: ${err.message}`, { cause: err, delayS: 60, keepAttempt: true });
    throw new RetryableError(`bridge ${req.kind}: ${(err as Error).message}`, { cause: err });
  }
  const durationMs = Math.round(performance.now() - t0);
  throwIfLeaseLost(ctx.signal); // a lost lease while the extension worked: drop the result, write nothing
  if (resp.ok) {
    ctx.log.debug({ kind: req.kind, durationMs }, "bridge ok");
    return resp.result;
  }
  const e = resp.error;
  ctx.log.warn({ kind: req.kind, durationMs, code: e.code, retryable: e.retryable, retryAfterS: e.retryAfterS, error: e.message }, "bridge error");
  throw new BridgeCallError(req.kind, e.code, e.message, e.retryable, e.retryAfterS);
}

/** Trip the breaker: pause all IG jobs of this user (server + local state). */
export async function tripBreaker(ctx: Pick<JobCtx, "supabase" | "log" | "ig">, code: "IG_CHALLENGE" | "IG_RATE_LIMITED", retryAfterS?: number): Promise<number> {
  const until = breakerUntil(Date.now(), retryAfterS);
  ctx.ig.pausedUntil = Math.max(ctx.ig.pausedUntil, until);
  ctx.ig.reason = breakerStatus(code);
  const { error } = await ctx.supabase.rpc("web_ig_pause", { p_until: new Date(until).toISOString(), p_status: breakerStatus(code) });
  if (error) ctx.log.error({ err: error }, "web_ig_pause failed (local pause still active)");
  ctx.log.warn({ code, pausedUntil: new Date(until).toISOString() }, "IG breaker tripped; IG jobs paused");
  return until;
}

/** Take n units of the daily IG budget; exhausted -> local IG pause until UTC midnight + RetryableError. */
export async function takeBudget(ctx: JobCtx, n = 1): Promise<void> {
  if (n <= 0) return;
  throwIfLeaseLost(ctx.signal);
  const { data, error } = await ctx.supabase.rpc("web_ig_take_budget", { p_worker: ctx.workerId, p_n: n });
  if (error) throw new RetryableError(`web_ig_take_budget: ${error.message}`, { cause: error });
  if (data === true) return;
  const delayS = secondsToUtcMidnight(Date.now());
  ctx.ig.pausedUntil = Math.max(ctx.ig.pausedUntil, Date.now() + delayS * 1000);
  ctx.ig.reason = "budget";
  ctx.log.warn({ delayS }, "IG daily budget exhausted; IG jobs paused until tomorrow");
  throw new RetryableError("IG daily budget exhausted", { delayS, keepAttempt: true });
}

/**
 * One Instagram bridge call: budget (igCost estimate, or opts.cost), then call; breaker codes pause IG and requeue the job after the pause,
 * logged out pauses IG locally for a few minutes. Other errors propagate as BridgeCallError.
 */
export async function igCall<K extends BridgeKind>(ctx: JobCtx, req: RequestOf<K>, opts: { cost?: number } = {}): Promise<BridgeResult<K>> {
  await takeBudget(ctx, opts.cost ?? igCost(req as { kind: BridgeKind; limit?: number }));
  try {
    return await callBridge(ctx, req);
  } catch (err) {
    if (!(err instanceof BridgeCallError)) throw err;
    if (isBreakerCode(err.code)) {
      const until = await tripBreaker(ctx, err.code, err.retryAfterS);
      throw new RetryableError(err.message, { cause: err, delayS: Math.ceil((until - Date.now()) / 1000), keepAttempt: true });
    }
    if (err.code === "IG_LOGGED_OUT" || err.code === "IG_NO_TAB") {
      ctx.ig.pausedUntil = Math.max(ctx.ig.pausedUntil, Date.now() + LOGGED_OUT_RETRY_MS);
      ctx.ig.reason = err.code === "IG_LOGGED_OUT" ? "logged_out" : "no_tab";
      throw new RetryableError(err.message, { cause: err, delayS: LOGGED_OUT_RETRY_MS / 1000, keepAttempt: true });
    }
    throw err;
  }
}
