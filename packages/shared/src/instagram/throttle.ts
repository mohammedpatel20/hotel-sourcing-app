// IG pacing (ADR-001): random delay between requests, daily budget on runners.requests_today/budget_date,
// circuit breaker on challenge / rate limit: pause_runner_jobs(local, now + 3 h) and runner status paused.
import { FatalError, RetryableError, type Db } from "../jobs/types";
import type { Logger } from "../logger";
import {
  IgChallengeError,
  IgError,
  IgNotFoundError,
  IgRateLimitError,
  type DownloadedReel,
  type InstagramSource,
  type ReelListing,
} from "./types";

export const BREAKER_PAUSE_MS = 3 * 60 * 60 * 1000;

export class IgBudgetExceededError extends IgError {
  constructor(message: string, public readonly resetAt: Date) {
    super(message);
  }
}

export interface ThrottleOptions {
  supabase: Db;
  runnerId: string;
  log: Logger;
  minDelayMs?: number; // IG_MIN_DELAY_MS (3000)
  maxDelayMs?: number; // IG_MAX_DELAY_MS (6000)
  dailyBudget?: number; // IG_DAILY_BUDGET (300)
  pauseMs?: number; // 3 h
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const envInt = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v >= 0 && process.env[name] !== "" && process.env[name] !== undefined ? v : def;
};
const utcDate = (d: Date) => d.toISOString().slice(0, 10);
const nextUtcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));

export class IgThrottle {
  readonly minDelayMs: number;
  readonly maxDelayMs: number;
  readonly dailyBudget: number;
  readonly pauseMs: number;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private lastRequestAt: number | null = null;

  constructor(private readonly opts: ThrottleOptions) {
    this.minDelayMs = opts.minDelayMs ?? envInt("IG_MIN_DELAY_MS", 3000);
    this.maxDelayMs = Math.max(this.minDelayMs, opts.maxDelayMs ?? envInt("IG_MAX_DELAY_MS", 6000));
    this.dailyBudget = opts.dailyBudget ?? envInt("IG_DAILY_BUDGET", 300);
    this.pauseMs = opts.pauseMs ?? BREAKER_PAUSE_MS;
    this.now = opts.now ?? (() => new Date());
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
  }

  private async runner() {
    const { supabase, runnerId } = this.opts;
    const { data, error } = await supabase
      .from("runners")
      .select("id,status,paused_until,requests_today,budget_date")
      .eq("id", runnerId)
      .maybeSingle();
    if (error) throw new RetryableError(`runners read failed: ${error.message}`);
    if (data) return data;
    const fresh = { id: runnerId, kind: "local" as const, status: "online" as const, requests_today: 0, budget_date: utcDate(this.now()) };
    const ins = await supabase.from("runners").upsert(fresh, { onConflict: "id" });
    if (ins.error) throw new RetryableError(`runners upsert failed: ${ins.error.message}`);
    return { ...fresh, paused_until: null as string | null };
  }

  private async event(kind: string, data: Record<string, unknown>) {
    const { error } = await this.opts.supabase
      .from("events")
      .insert({ entity: "runner", entity_id: this.opts.runnerId, kind, data: data as never });
    if (error) this.opts.log.warn({ err: error, kind }, "runner event insert failed");
  }

  /**
   * beforeClaim gate. false while the breaker is open or today's budget is used up.
   * Closes an expired breaker (status online, runner_resumed event).
   */
  async gate(): Promise<boolean> {
    const r = await this.runner();
    const now = this.now();
    if (r.paused_until && new Date(r.paused_until) > now) return false;
    if (r.status === "paused" || r.paused_until) {
      const { error } = await this.opts.supabase
        .from("runners")
        .update({ status: "online", paused_until: null, pause_reason: null })
        .eq("id", this.opts.runnerId);
      if (error) throw new RetryableError(`runners resume failed: ${error.message}`);
      this.opts.log.info("ig circuit breaker closed, runner online");
      await this.event("runner_resumed", {});
    }
    const used = r.budget_date === utcDate(now) ? r.requests_today : 0;
    if (used >= this.dailyBudget) {
      this.opts.log.debug({ used, budget: this.dailyBudget }, "ig daily budget exhausted");
      return false;
    }
    return true;
  }

  /** Call before every IG request: waits a random min..max gap since the last request and counts it in the budget. */
  async beforeRequest(): Promise<void> {
    const now = this.now();
    const r = await this.runner();
    const today = utcDate(now);
    const used = r.budget_date === today ? r.requests_today : 0;
    if (used >= this.dailyBudget) {
      throw new IgBudgetExceededError(`IG daily budget ${this.dailyBudget} used`, nextUtcMidnight(now));
    }
    if (this.lastRequestAt !== null) {
      const gap = this.minDelayMs + this.random() * (this.maxDelayMs - this.minDelayMs);
      const wait = Math.round(gap - (now.getTime() - this.lastRequestAt));
      if (wait > 0) {
        this.opts.log.debug({ waitMs: wait }, "ig throttle wait");
        await this.sleep(wait);
      }
    }
    this.lastRequestAt = this.now().getTime();
    const { error } = await this.opts.supabase
      .from("runners")
      .update({ requests_today: used + 1, budget_date: today, last_seen: this.now().toISOString() })
      .eq("id", this.opts.runnerId);
    if (error) this.opts.log.warn({ err: error }, "budget counter update failed");
  }

  /** Open the breaker: push all queued local jobs past now + pauseMs, runner paused, runner_paused event. */
  async trip(err: IgError): Promise<Date> {
    const until = new Date(this.now().getTime() + this.pauseMs);
    const reason = `${err.name}: ${err.message}`.slice(0, 500);
    const { data: moved, error } = await this.opts.supabase.rpc("pause_runner_jobs", { p_runner: "local", p_until: until.toISOString() });
    if (error) this.opts.log.error({ err: error }, "pause_runner_jobs failed");
    const upd = await this.opts.supabase
      .from("runners")
      .update({ status: "paused", paused_until: until.toISOString(), pause_reason: reason })
      .eq("id", this.opts.runnerId);
    if (upd.error) this.opts.log.error({ err: upd.error }, "runner pause update failed");
    this.opts.log.warn({ until: until.toISOString(), reason, jobsPaused: moved ?? null }, "ig circuit breaker open");
    await this.event("runner_paused", { until: until.toISOString(), reason, jobsPaused: moved ?? null });
    return until;
  }

  /** Run one IG request under throttle + breaker. IG errors are translated to job errors (see toJobError). */
  async request<T>(what: string, fn: () => Promise<T>): Promise<T> {
    await this.beforeRequest().catch((e: unknown) => {
      throw this.toJobError(e);
    });
    const t0 = performance.now();
    try {
      const out = await fn();
      this.opts.log.debug({ what, durationMs: Math.round(performance.now() - t0) }, "ig request ok");
      return out;
    } catch (e) {
      this.opts.log.warn({ what, err: e, durationMs: Math.round(performance.now() - t0) }, "ig request failed");
      if (e instanceof IgChallengeError || e instanceof IgRateLimitError) {
        const until = await this.trip(e);
        throw new RetryableError(e.message, { cause: e, delayS: Math.ceil((until.getTime() - this.now().getTime()) / 1000), keepAttempt: true });
      }
      throw this.toJobError(e);
    }
  }

  /** IgNotFoundError -> FatalError; budget -> retry after UTC midnight; other IgError -> RetryableError; else unchanged. */
  toJobError(e: unknown): unknown {
    if (e instanceof IgNotFoundError) return new FatalError(e.message, { cause: e });
    if (e instanceof IgBudgetExceededError) {
      return new RetryableError(e.message, { cause: e, delayS: Math.ceil((e.resetAt.getTime() - this.now().getTime()) / 1000), keepAttempt: true });
    }
    if (e instanceof IgError) return new RetryableError(e.message, { cause: e });
    return e;
  }

  /** InstagramSource whose calls go through request(). */
  wrap(source: InstagramSource): InstagramSource {
    return {
      listReels: (handle: string, limit: number): Promise<ReelListing[]> =>
        this.request(`listReels @${handle}`, () => source.listReels(handle, limit)),
      downloadReel: (code: string, destPath: string): Promise<DownloadedReel> =>
        this.request(`downloadReel ${code}`, () => source.downloadReel(code, destPath)),
    };
  }
}
