// Job loop (P2.3). Claims jobs for one runner, validates payloads, runs handlers, heartbeats, retries with backoff.
// Job transition events (job_started/done/retry/failed) are written by the SQL functions; ctx.emit adds extra rows.
import { ZodError } from "zod";
import { JobType } from "../schemas/enums";
import { JobPayloadByType } from "../schemas/jobs";
import type { Database } from "../db-types";
import {
  FatalError,
  RetryableError,
  type JobContext,
  type ParsedJob,
  type RunJobLoopOptions,
} from "./types";

type JobRowDb = Database["public"]["Tables"]["jobs"]["Row"];

export const BACKOFF_BASE_S = 30;
export const BACKOFF_MAX_S = 3600;
export const HEARTBEAT_MS = 30_000;
export const RUNNER_HEARTBEAT_MS = 15_000;
export const REQUEUE_SWEEP_MS = 60_000;
export const STALE_TIMEOUT = "2 minutes";

export interface ErrorClass {
  retry: boolean;
  delayS: number;
  /** Requeue without consuming an attempt (fail_job p_keep_attempt). */
  keepAttempt?: boolean;
}

/** Retry delay for a job that just ran its `attempts`-th attempt: 30 s, 60 s, 120 s ... capped at 1 h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(BACKOFF_BASE_S * 2 ** Math.max(attempts - 1, 0), BACKOFF_MAX_S);
}

/** FatalError and ZodError: no retry. RetryableError and anything else: retry with backoff (or err.delayS). */
export function classifyError(err: unknown, attempts: number): ErrorClass {
  if (err instanceof FatalError || err instanceof ZodError) return { retry: false, delayS: 0 };
  if (err instanceof RetryableError && err.delayS !== undefined) {
    return { retry: true, delayS: Math.max(0, err.delayS), ...(err.keepAttempt ? { keepAttempt: true } : {}) };
  }
  if (err instanceof RetryableError && err.keepAttempt) return { retry: true, delayS: backoffSeconds(attempts), keepAttempt: true };
  return { retry: true, delayS: backoffSeconds(attempts) };
}

function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return msg.length > 2000 ? `${msg.slice(0, 2000)}...` : msg;
}

/** Validate a claimed row. Throws FatalError (unknown type) or ZodError (bad payload). */
export function parseJobRow(row: JobRowDb): ParsedJob {
  const type = JobType.safeParse(row.type);
  if (!type.success) throw new FatalError(`unknown job type ${row.type}`);
  const payload = JobPayloadByType[type.data].parse(row.payload);
  return {
    id: row.id,
    type: type.data,
    runner: row.runner as ParsedJob["runner"],
    payload,
    hotelId: row.hotel_id,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
  };
}

export async function runJobLoop(opts: RunJobLoopOptions): Promise<void> {
  const { runner, workerId, handlers, supabase } = opts;
  const pollMs = opts.pollMs ?? Number(process.env.WORKER_POLL_MS ?? 2000);
  const heartbeatMs = opts.heartbeatMs ?? HEARTBEAT_MS;
  // Bind every child directly on opts.log: createLogger's child override drops intermediate child bindings.
  const base = { runner, workerId };
  const log = opts.log.child(base);

  let stopping = false;
  let wake: (() => void) | null = null;
  const stop = (reason: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ reason }, "job loop stopping (finishing current job)");
    wake?.();
  };
  const onSignal = (sig: NodeJS.Signals) => {
    if (stopping) {
      log.warn({ signal: sig }, "second signal, exiting now");
      process.exit(130);
    }
    stop(sig);
  };
  const handleSignals = opts.handleSignals ?? true;
  if (handleSignals) {
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
  }
  const onAbort = () => stop("abort");
  if (opts.signal?.aborted) stopping = true;
  opts.signal?.addEventListener("abort", onAbort);

  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(t);
        wake = null;
        resolve();
      };
    });

  const runnerBeat = async () => {
    const { error } = await supabase
      .from("runners")
      .upsert({ id: workerId, kind: runner, last_seen: new Date().toISOString() }, { onConflict: "id" });
    if (error) log.warn({ err: error }, "runner heartbeat failed");
  };
  const sweep = async () => {
    const { data, error } = await supabase.rpc("requeue_stale_jobs", { p_timeout: STALE_TIMEOUT });
    if (error) log.warn({ err: error }, "requeue_stale_jobs failed");
    else if (data) log.warn({ requeued: data }, "requeued stale jobs");
  };
  const safe = (fn: () => Promise<void>) => () => {
    fn().catch((err: unknown) => log.warn({ err }, "background task failed"));
  };

  await runnerBeat();
  {
    const { error } = await supabase.from("runners").update({ status: "online" }).eq("id", workerId).eq("status", "offline");
    if (error) log.warn({ err: error }, "runner status update failed");
  }
  await sweep().catch((err: unknown) => log.warn({ err }, "requeue sweep failed"));
  const timers = [
    setInterval(safe(runnerBeat), opts.runnerHeartbeatMs ?? RUNNER_HEARTBEAT_MS),
    setInterval(safe(sweep), opts.requeueMs ?? REQUEUE_SWEEP_MS),
  ];
  log.info({ pollMs, handlers: Object.keys(handlers) }, "job loop started");

  const runOne = async (row: JobRowDb) => {
    const jlog = opts.log.child({ ...base, jobId: row.id, jobType: row.type, hotelId: row.hotel_id ?? undefined });
    const t0 = performance.now();
    const ms = () => Math.round(performance.now() - t0);
    const lease = setInterval(
      safe(async () => {
        const { data, error } = await supabase.rpc("touch_job", { p_id: row.id, p_worker: workerId });
        if (error) jlog.warn({ err: error }, "job heartbeat failed");
        else if (data === false) jlog.warn("job lease lost (requeued as stale?)");
      }),
      heartbeatMs,
    );
    const ctx: JobContext = {
      supabase,
      log: jlog,
      workerId,
      emit: async (kind, data = {}) => {
        const { error } = await supabase
          .from("events")
          .insert({ entity: "job", entity_id: row.id, hotel_id: row.hotel_id, kind, data: data as Database["public"]["Tables"]["events"]["Insert"]["data"] });
        if (error) jlog.warn({ err: error, kind }, "emit event failed");
      },
    };
    try {
      jlog.info({ attempts: row.attempts }, "job started");
      const job = parseJobRow(row);
      const handler = handlers[job.type];
      if (!handler) throw new FatalError(`no handler for ${job.type} on runner ${runner}`);
      await handler(job, ctx);
      const { data, error } = await supabase.rpc("complete_job", { p_id: row.id, p_worker: workerId }).maybeSingle();
      if (error) throw new RetryableError(`complete_job failed: ${error.message}`);
      if (!data) jlog.warn({ durationMs: ms() }, "job finished but lease was lost; result not recorded");
      else jlog.info({ durationMs: ms() }, "job done");
    } catch (err) {
      const cls = classifyError(err, row.attempts);
      const willRetry = cls.retry && (cls.keepAttempt || row.attempts < row.max_attempts);
      const { error } = await supabase
        .rpc("fail_job", {
          p_id: row.id,
          p_worker: workerId,
          p_error: errorMessage(err),
          p_retry_delay_seconds: cls.delayS,
          p_retry: cls.retry,
          p_keep_attempt: cls.keepAttempt ?? false,
        })
        .maybeSingle();
      if (error) jlog.error({ err: error }, "fail_job failed");
      const fields = { err, durationMs: ms(), attempts: row.attempts, retry: willRetry, delayS: willRetry ? cls.delayS : undefined, keepAttempt: cls.keepAttempt };
      if (willRetry) jlog.warn(fields, "job failed, will retry");
      else jlog.error(fields, "job failed");
    } finally {
      clearInterval(lease);
    }
  };

  try {
    while (!stopping) {
      let gateOpen = true;
      if (opts.beforeClaim) {
        try {
          gateOpen = await opts.beforeClaim();
        } catch (err) {
          log.warn({ err }, "beforeClaim failed");
          gateOpen = false;
        }
      }
      if (gateOpen && !stopping) {
        const { data, error } = await supabase
          .rpc("claim_job", { p_runner: runner, p_worker: workerId, ...(opts.hotelIds ? { p_hotel_ids: opts.hotelIds } : {}) })
          .maybeSingle();
        if (error) log.error({ err: error }, "claim_job failed");
        else if (data) {
          await runOne(data as JobRowDb);
          continue;
        }
      }
      if (!stopping) await sleep(pollMs);
    }
  } finally {
    for (const t of timers) clearInterval(t);
    if (handleSignals) {
      process.off("SIGINT", onSignal);
      process.off("SIGTERM", onSignal);
    }
    opts.signal?.removeEventListener("abort", onAbort);
    const { error } = await supabase.from("runners").update({ status: "offline", last_seen: new Date().toISOString() }).eq("id", workerId).eq("status", "online");
    if (error) log.warn({ err: error }, "runner offline update failed");
    log.info("job loop stopped");
  }
}

