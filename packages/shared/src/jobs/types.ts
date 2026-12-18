// Job handler contract (ADR-002 §6). Worker (cloud) and IG runner (local) implement handlers against these types.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../db-types";
import type { Logger } from "../logger";
import type { JobType, RunnerKind } from "../schemas/enums";
import type { JobPayloadMap } from "../schemas/jobs";

export type Db = SupabaseClient<Database>;

/** A claimed job whose payload passed zod validation for its type. */
export interface ParsedJob<T extends JobType = JobType> {
  id: string;
  type: T;
  runner: RunnerKind;
  payload: JobPayloadMap[T];
  hotelId: string | null;
  /** 1 on the first run (claim_job increments before the handler runs). */
  attempts: number;
  maxAttempts: number;
}

export type JobContext = {
  supabase: Db;
  /** Child logger bound with jobId, jobType, hotelId, runner. */
  log: Logger;
  workerId: string;
  /** Write an extra events row (entity 'job', entity_id = job id, hotel_id = job's hotel). */
  emit(kind: string, data?: object): Promise<void>;
};

export type JobHandler<T extends JobType = JobType> = (job: ParsedJob<T>, ctx: JobContext) => Promise<void>;

export interface RunJobLoopOptions {
  runner: RunnerKind;
  workerId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handlers: Partial<Record<JobType, JobHandler<any>>>;
  supabase: Db;
  log: Logger;
  /** Default WORKER_POLL_MS env or 2000. */
  pollMs?: number;
  /** Called before every claim; return false to skip this poll (IG budget / circuit breaker). */
  beforeClaim?: () => Promise<boolean>;
  /** Only claim jobs of these hotels (claim_job p_hotel_ids; tests / pipeline demo). Default: any job. */
  hotelIds?: string[];
  /** Stop the loop when aborted (in addition to SIGINT/SIGTERM). Finishes the current job first. */
  signal?: AbortSignal;
  /** Install SIGINT/SIGTERM handlers (default true). Tests pass false. */
  handleSignals?: boolean;
  /** Timer overrides (tests). Defaults: heartbeat 30 s, runner heartbeat 15 s, requeue sweep 60 s. */
  heartbeatMs?: number;
  runnerHeartbeatMs?: number;
  requeueMs?: number;
}

/** Handler error that should be retried with backoff (30 s * 2^(attempts-1)) until max_attempts. */
export class RetryableError extends Error {
  constructor(message: string, options?: { cause?: unknown; delayS?: number; keepAttempt?: boolean }) {
    super(message, options);
    this.name = "RetryableError";
    this.delayS = options?.delayS;
    this.keepAttempt = options?.keepAttempt ?? false;
  }
  /** Optional explicit retry delay in seconds (overrides backoff). */
  readonly delayS?: number;
  /** Requeue without consuming an attempt (IG circuit breaker / daily budget: not the job's fault). */
  readonly keepAttempt: boolean;
}

/** Handler error that must not be retried (job goes straight to failed). */
export class FatalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "FatalError";
  }
}
