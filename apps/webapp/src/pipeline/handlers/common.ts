import type { LlmCtx } from "../llm";
import type { JobCtx, ParsedJob } from "../types";

export function llmCtx(job: ParsedJob, ctx: JobCtx): LlmCtx {
  return { log: ctx.log, emit: ctx.emit, jobId: job.id, ...(ctx.signal ? { signal: ctx.signal } : {}) };
}

export const IG_HANDLE_RE = /^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/;
