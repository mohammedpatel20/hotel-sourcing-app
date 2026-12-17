// Browser job loop (port of packages/shared/src/jobs/loop.ts semantics onto the web_* RPCs).
// One runner per user across tabs is enforced by index.ts (Web Locks). Each tick: re-check the extension
// (hello) when due, compute claimable types (breaker/budget/folder), web_claim_job, run the handler with a
// web_touch_job lease, then web_complete_job or web_fail_job (backoff / keep-attempt / permanent).
// Background: web_worker_heartbeat every 20 s, web_requeue_stale every 60 s.
// Lease lost (web_touch_job -> false): the handler's AbortSignal fires, its DB client refuses new queries, bridge and
// LLM calls throw, and the loop neither completes nor fails the job (another worker may own it now; review M5).
import { ZodError } from "zod";
import { JobPayloadByType, JobType } from "@hsa/shared/schemas";
import type { Bridge } from "../lib/bridge";
import type { Logger } from "../lib/log";
import { claimableTypes, igUsable, readinessState, type PipelineState, type Readiness } from "./breaker";
import { throwIfLeaseLost } from "./bridge-call";
import { BridgeCallError, FatalError, RetryableError } from "./errors";
import { materializeNext } from "./materialize";
import type { Db, IgState, JobCtx, JobHandler, ParsedJob } from "./types";

export const BACKOFF_BASE_S = 30;
export const BACKOFF_MAX_S = 3600;
export const POLL_MS = 2_000;
export const WORKER_HEARTBEAT_MS = 20_000;
export const TOUCH_MS = 30_000;
export const REQUEUE_MS = 60_000;
export const HELLO_MS = 5_000;
export const STALE_TIMEOUT = "2 minutes";
/** Idle sweep for clip files missing on this computer (reassigned hotels): at most this often when nothing is found. */
export const MATERIALIZE_MS = 30_000;

/** Wrap the DB client so no new query starts once the lease is lost (reads and writes; the job is not ours). */
export function leaseGuardedDb(db: Db, signal: AbortSignal): Db {
  return new Proxy(db, {
    get(target, prop) {
      const v: unknown = Reflect.get(target, prop, target);
      if (typeof v !== "function") return v;
      const fn = (v as (...a: unknown[]) => unknown).bind(target);
      if (prop !== "from" && prop !== "rpc" && prop !== "schema") return fn;
      return (...a: unknown[]) => {
        throwIfLeaseLost(signal);
        return fn(...a);
      };
    },
  });
}

export interface JobRowLite {
  id: string;
  type: string;
  payload: unknown;
  hotel_id: string | null;
  attempts: number;
  max_attempts: number;
}

export interface ErrorClass {
  retry: boolean;
  delayS: number;
  keepAttempt?: boolean;
}

export function backoffSeconds(attempts: number): number {
  return Math.min(BACKOFF_BASE_S * 2 ** Math.max(attempts - 1, 0), BACKOFF_MAX_S);
}

/** FatalError / ZodError / non-retryable bridge errors: no retry. Everything else: retry with backoff or its delay. */
export function classifyError(err: unknown, attempts: number): ErrorClass {
  if (err instanceof FatalError || err instanceof ZodError) return { retry: false, delayS: 0 };
  if (err instanceof RetryableError) {
    const delayS = err.delayS !== undefined ? Math.max(0, Math.round(err.delayS)) : backoffSeconds(attempts);
    return { retry: true, delayS, ...(err.keepAttempt ? { keepAttempt: true } : {}) };
  }
  if (err instanceof BridgeCallError) {
    if (err.code === "NO_FOLDER") return { retry: true, delayS: 60, keepAttempt: true };
    if (!err.retryable) return { retry: false, delayS: 0 };
    return { retry: true, delayS: err.retryAfterS ?? backoffSeconds(attempts) };
  }
  return { retry: true, delayS: backoffSeconds(attempts) };
}

export function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return msg.length > 2000 ? `${msg.slice(0, 2000)}...` : msg;
}

/** Validate a claimed row. Throws FatalError (unknown type) or ZodError (bad payload). */
export function parseJobRow(row: JobRowLite): ParsedJob {
  const type = JobType.safeParse(row.type);
  if (!type.success) throw new FatalError(`unknown job type ${row.type}`);
  const payload = JobPayloadByType[type.data].parse(row.payload);
  return { id: row.id, type: type.data, payload, hotelId: row.hotel_id, attempts: row.attempts, maxAttempts: row.max_attempts };
}

export interface CurrentJob {
  jobId: string;
  type: string;
  hotelId: string | null;
  startedAt: string;
}

export interface RunnerSnapshot {
  state: PipelineState;
  message: string | null;
  current: CurrentJob | null;
  counts: { done: number; failed: number; retried: number };
  readiness: Readiness;
  igReason: string | null;
  lastError: string | null;
}

export interface RunnerDeps {
  supabase: Db;
  bridge: Bridge;
  userId: string;
  workerId: string;
  log: Logger;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handlers: Partial<Record<JobType, JobHandler<any>>>;
  appVersion?: string;
  browser?: string;
  pollMs?: number;
  heartbeatMs?: number;
  touchMs?: number;
  requeueMs?: number;
  helloMs?: number;
  materializeMs?: number;
  onChange?: (s: RunnerSnapshot) => void;
}

export class PipelineRunner {
  readonly ig: IgState = { pausedUntil: 0, reason: null };
  readiness: Readiness = { extension: false, folderReady: false, igLoggedIn: null, igPausedUntil: 0 };
  counts = { done: 0, failed: 0, retried: 0 };
  current: CurrentJob | null = null;
  lastError: string | null = null;
  extVersion: string | null = null;
  private serverPausedUntil = 0;
  private lastHello = 0;
  private nextMaterialize = 0;
  private readonly materializeSkip = new Set<string>();
  private readonly log: Logger;

  constructor(private readonly d: RunnerDeps) {
    this.log = d.log.child({ workerId: d.workerId });
  }

  snapshot(): RunnerSnapshot {
    const now = Date.now();
    const readiness = { ...this.readiness, igPausedUntil: Math.max(this.serverPausedUntil, this.ig.pausedUntil) };
    const ready = readinessState(readiness, now);
    const state: PipelineState = ready === "running" && this.lastError ? "error" : ready;
    let message: string | null = null;
    if (state === "paused-ig") message = readiness.igLoggedIn === false ? "Instagram logged out in this browser" : `Instagram paused (${this.ig.reason ?? "breaker"}) until ${new Date(readiness.igPausedUntil).toLocaleTimeString()}`;
    else if (state === "no-extension") message = "Extension not reachable";
    else if (state === "error") message = this.lastError;
    return { state, message, current: this.current, counts: { ...this.counts }, readiness, igReason: this.ig.reason, lastError: this.lastError };
  }
  private lastStateKey = "";
  private changed() {
    const snap = this.snapshot();
    // Activity feed: say when processing becomes blocked / unblocked and why.
    const key = `${snap.state}|${snap.message ?? ""}`;
    if (key !== this.lastStateKey) {
      this.lastStateKey = key;
      if (snap.state === "running") this.log.info("ready: looking for queued jobs on your hotels");
      else this.log.warn({ state: snap.state }, `waiting: ${snap.message ?? snap.state}`);
    }
    this.d.onChange?.(snap);
  }
  private idleLogged = false;

  /** hello -> readiness (extension, folder, IG login). */
  async hello(): Promise<void> {
    this.lastHello = Date.now();
    try {
      const r = await this.d.bridge.call({ kind: "hello", appVersion: this.d.appVersion ?? "0.0.0" });
      if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
      this.extVersion = r.result.extVersion;
      if (this.readiness.igLoggedIn === false && r.result.igLoggedIn && this.ig.reason === "logged_out") this.ig.pausedUntil = 0; // logged in again
      this.readiness = { ...this.readiness, extension: true, folderReady: r.result.folderReady, igLoggedIn: r.result.igLoggedIn };
    } catch (err) {
      if (this.readiness.extension) this.log.warn({ err }, "extension not reachable");
      this.readiness = { ...this.readiness, extension: false };
    }
    this.changed();
  }

  /** web_worker_heartbeat: registers this worker (needed before claim/budget) and reads the server IG pause. */
  async heartbeat(): Promise<void> {
    const { igLoggedIn } = this.readiness;
    const breakerActive = this.ig.pausedUntil > Date.now() && (this.ig.reason === "challenge" || this.ig.reason === "rate_limited");
    const igStatus = breakerActive ? null : igLoggedIn === true ? "ok" : igLoggedIn === false ? "logged_out" : "unknown";
    const { data, error } = await this.d.supabase
      .rpc("web_worker_heartbeat", {
        p_worker: this.d.workerId,
        p_browser: this.d.browser ?? null,
        p_ext_version: this.extVersion,
        p_app_version: this.d.appVersion ?? null,
        p_ig_status: igStatus,
      })
      .maybeSingle();
    if (error) {
      this.log.warn({ err: error }, "worker heartbeat failed");
      return;
    }
    const row = data as { ig_paused_until?: string | null } | null;
    this.serverPausedUntil = row?.ig_paused_until ? Date.parse(row.ig_paused_until) : 0;
    this.changed();
  }

  async sweep(): Promise<void> {
    const { data, error } = await this.d.supabase.rpc("web_requeue_stale", { p_timeout: STALE_TIMEOUT });
    if (error) this.log.warn({ err: error }, "web_requeue_stale failed");
    else if (data) this.log.warn({ requeued: data }, "requeued stale jobs");
  }

  /** One claim attempt. true = a job ran (caller polls again immediately). */
  async tick(): Promise<boolean> {
    if (!this.readiness.extension || Date.now() - this.lastHello >= (this.d.helloMs ?? HELLO_MS)) await this.hello();
    const now = Date.now();
    const types = claimableTypes({ ...this.readiness, igPausedUntil: Math.max(this.serverPausedUntil, this.ig.pausedUntil) }, now);
    if (!types.length) return false;
    const { data, error } = await this.d.supabase.rpc("web_claim_job", { p_worker: this.d.workerId, p_types: types }).maybeSingle();
    if (error) {
      this.lastError = `web_claim_job: ${error.message}`;
      this.log.error({ err: error }, "web_claim_job failed");
      this.changed();
      return false;
    }
    if (this.lastError) {
      this.lastError = null;
      this.changed();
    }
    if (!data) {
      if (!this.idleLogged) { this.idleLogged = true; this.log.info("nothing to do right now"); }
      return types.includes("download_reel") ? this.materialize() : false;
    }
    this.idleLogged = false;
    await this.runJob(data as JobRowLite);
    return true;
  }

  private igReady = () => igUsable({ ...this.readiness, igPausedUntil: Math.max(this.serverPausedUntil, this.ig.pausedUntil) }, Date.now());

  /**
   * No job to claim (and IG + folder usable): re-create one clip file that is missing on this computer (hotel
   * reassigned to this user). true = worked on a clip (poll again now). Not a job: idempotent, nothing to lease.
   */
  async materialize(): Promise<boolean> {
    if (Date.now() < this.nextMaterialize) return false;
    const mlog = this.log.child({ kind: "materialize" });
    const ctx: JobCtx = {
      supabase: this.d.supabase,
      bridge: this.d.bridge,
      log: mlog,
      userId: this.d.userId,
      workerId: this.d.workerId,
      ig: this.ig,
      igReady: this.igReady,
      emit: async () => {},
    };
    this.current = { jobId: "", type: "prepare_clip", hotelId: null, startedAt: new Date().toISOString() };
    try {
      if (await materializeNext(ctx, this.materializeSkip)) return true;
      this.nextMaterialize = Date.now() + (this.d.materializeMs ?? MATERIALIZE_MS);
      return false;
    } catch (err) {
      if (err instanceof BridgeCallError && err.code === "NO_FOLDER") this.readiness = { ...this.readiness, folderReady: false };
      mlog.warn({ err }, "re-creating a clip file failed; retrying later");
      this.nextMaterialize = Date.now() + (this.d.materializeMs ?? MATERIALIZE_MS);
      return false;
    } finally {
      this.current = null;
      this.changed();
    }
  }

  async runJob(row: JobRowLite): Promise<void> {
    const { supabase, workerId } = this.d;
    const jlog = this.log.child({ jobId: row.id, jobType: row.type, hotelId: row.hotel_id ?? undefined });
    const t0 = performance.now();
    const ms = () => Math.round(performance.now() - t0);
    this.current = { jobId: row.id, type: row.type, hotelId: row.hotel_id, startedAt: new Date().toISOString() };
    this.changed();
    const leaseAc = new AbortController();
    const lease = setInterval(() => {
      if (leaseAc.signal.aborted) return;
      supabase
        .rpc("web_touch_job", { p_id: row.id, p_worker: workerId })
        .then(({ data, error }) => {
          if (error) jlog.warn({ err: error }, "job heartbeat failed");
          else if (data === false && !leaseAc.signal.aborted) {
            jlog.warn("job lease lost (requeued as stale?); aborting handler");
            leaseAc.abort();
          }
        }, (err: unknown) => jlog.warn({ err }, "job heartbeat failed"));
    }, this.d.touchMs ?? TOUCH_MS);
    const ctx: JobCtx = {
      supabase: leaseGuardedDb(supabase, leaseAc.signal),
      signal: leaseAc.signal,
      bridge: this.d.bridge,
      log: jlog,
      userId: this.d.userId,
      workerId,
      ig: this.ig,
      igReady: this.igReady,
      emit: async (kind, data = {}) => {
        const { error } = await supabase.from("events").insert({ entity: "job", entity_id: row.id, hotel_id: row.hotel_id, kind, data });
        if (error) jlog.warn({ err: error, kind }, "emit event failed");
      },
    };
    try {
      jlog.info({ attempts: row.attempts }, "job started");
      const job = parseJobRow(row);
      const handler = this.d.handlers[job.type];
      if (!handler) throw new FatalError(`no handler for ${job.type}`);
      await handler(job, ctx);
      throwIfLeaseLost(leaseAc.signal);
      const { data, error } = await supabase.rpc("web_complete_job", { p_id: row.id, p_worker: workerId }).maybeSingle();
      if (error) throw new RetryableError(`web_complete_job failed: ${error.message}`);
      if (!data) jlog.warn({ durationMs: ms() }, "job finished but lease was lost; result not recorded");
      else jlog.info({ durationMs: ms() }, "job done");
      this.counts.done++;
    } catch (err) {
      if (leaseAc.signal.aborted) {
        // Not ours any more: do not complete or fail (that would clobber the new owner's run).
        jlog.warn({ err, durationMs: ms() }, "job abandoned after lease loss; nothing recorded");
        return;
      }
      const cls = classifyError(err, row.attempts);
      if (err instanceof BridgeCallError && err.code === "NO_FOLDER") this.readiness = { ...this.readiness, folderReady: false };
      const willRetry = cls.retry && (cls.keepAttempt || row.attempts < row.max_attempts);
      const { error } = await supabase
        .rpc("web_fail_job", {
          p_id: row.id,
          p_worker: workerId,
          p_error: errorMessage(err),
          p_retry_delay_seconds: cls.delayS,
          p_retry: cls.retry,
          p_permanent: !cls.retry,
          p_keep_attempt: cls.keepAttempt ?? false,
        })
        .maybeSingle();
      if (error) jlog.error({ err: error }, "web_fail_job failed");
      const fields = { err, durationMs: ms(), attempts: row.attempts, retry: willRetry, delayS: willRetry ? cls.delayS : undefined, keepAttempt: cls.keepAttempt };
      if (willRetry) {
        this.counts.retried++;
        jlog.warn(fields, "job failed, will retry");
      } else {
        this.counts.failed++;
        jlog.error(fields, "job failed");
      }
    } finally {
      clearInterval(lease);
      this.current = null;
      this.changed();
    }
  }

  /** Run until aborted (finishes the current job first). */
  async run(signal: AbortSignal): Promise<void> {
    const safe = (fn: () => Promise<void>) => () => void fn().catch((err: unknown) => this.log.warn({ err }, "background task failed"));
    await this.hello();
    await this.heartbeat();
    await this.sweep().catch((err: unknown) => this.log.warn({ err }, "requeue sweep failed"));
    const timers = [
      setInterval(safe(() => this.heartbeat()), this.d.heartbeatMs ?? WORKER_HEARTBEAT_MS),
      setInterval(safe(() => this.sweep()), this.d.requeueMs ?? REQUEUE_MS),
    ];
    this.log.info({ pollMs: this.d.pollMs ?? POLL_MS }, "pipeline loop started");
    try {
      while (!signal.aborted) {
        let worked = false;
        try {
          worked = await this.tick();
        } catch (err) {
          this.lastError = errorMessage(err);
          this.log.error({ err }, "pipeline tick failed");
          this.changed();
        }
        if (!worked && !signal.aborted) await sleep(this.d.pollMs ?? POLL_MS, signal);
      }
    } finally {
      for (const t of timers) clearInterval(t);
      this.log.info("pipeline loop stopped");
    }
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
