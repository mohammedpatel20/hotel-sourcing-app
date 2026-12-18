// Job error classes (same semantics as @hsa/shared/jobs/types; redefined here so browser code never pulls the
// shared jobs index, which imports node-only modules).
import type { BridgeErrorCode } from "@hsa/ig-bridge";

/** Retry with backoff (30 s * 2^(attempts-1), max 1 h) or an explicit delay. */
export class RetryableError extends Error {
  readonly delayS?: number;
  /** Not the job's fault (IG breaker / budget / extension missing). The web RPCs have no keep-attempt flag yet. */
  readonly keepAttempt: boolean;
  constructor(message: string, options?: { cause?: unknown; delayS?: number; keepAttempt?: boolean }) {
    super(message, options);
    this.name = "RetryableError";
    this.delayS = options?.delayS;
    this.keepAttempt = options?.keepAttempt ?? false;
  }
}

/** Never retried: job goes straight to failed. */
export class FatalError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "FatalError";
  }
}

/** A bridge call answered { ok:false }. Handlers catch specific codes (IG_NOT_FOUND, NOT_DOWNLOADED, SPEC_FAILED). */
export class BridgeCallError extends Error {
  constructor(
    readonly kind: string,
    readonly code: BridgeErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly retryAfterS?: number,
  ) {
    super(`${kind}: ${code}: ${message}`);
    this.name = "BridgeCallError";
  }
}
