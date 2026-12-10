import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobPayloadMap, JobType } from "@hsa/shared/schemas";
import type { Bridge } from "../lib/bridge";
import type { Logger } from "../lib/log";

/** Untyped client: generated web db-types arrive later (ARC). Any typed SupabaseClient is assignable. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = SupabaseClient<any, any, any>;

export interface ParsedJob<T extends JobType = JobType> {
  id: string;
  type: T;
  payload: JobPayloadMap[T];
  hotelId: string | null;
  attempts: number;
  maxAttempts: number;
}

/** Local IG state shared by the loop and handlers (breaker / budget / login). */
export interface IgState {
  pausedUntil: number; // epoch ms; 0 = not paused
  reason: string | null;
}

export interface JobCtx {
  supabase: Db;
  bridge: Bridge;
  /** Child logger bound with jobId, jobType, hotelId. */
  log: Logger;
  userId: string;
  workerId: string;
  ig: IgState;
  /**
   * Aborted when the job lease is lost (web_touch_job returned false): another worker may own the job now.
   * ctx.supabase then refuses new queries and bridge/LLM calls throw LeaseLostError; the loop records nothing.
   */
  signal?: AbortSignal;
  /** Instagram usable right now (extension + logged in + not paused). Media steps that must re-download a raw reel
   *  inline check it first (the loop only gates IG job types). Absent = assume usable. */
  igReady?: () => boolean;
  /** Extra events row (entity 'job', entity_id = job id, hotel_id = job's hotel). */
  emit(kind: string, data?: object): Promise<void>;
}

export type JobHandler<T extends JobType = JobType> = (job: ParsedJob<T>, ctx: JobCtx) => Promise<void>;
