# ADR-002: Phase 2 contract additions (from Gate 1 review)

Status: Accepted by ORC (2026-12-06). Source: docs/reviews/phase-1.md.

1. **Atomic QC actions (BE, migration `20261206000004_qc_action.sql`).** SECURITY DEFINER RPC `apply_qc_action(p_clip_id, p_action, p_rating, p_remark, p_user)` does everything in one transaction with `select ... for update` on the clip: idempotent repeat = no-op, conflicting action on a decided clip = error (route maps to 409), events row. approve -> then `check_hotel_complete`. needs_editing -> `enqueue_job('revise_clip', ...)`. reject -> `replace_clip_reel(clip_id, reason)`.
   - `replace_clip_reel(p_clip_id, p_reason)` (same migration, also called by the worker when Reviser returns `replace:true`): mark reel `discarded`, pick next candidate reel of the **same category** (not picked, not discarded, best `pick_rank`), mark it picked, enqueue `download_reel` for the same slot with `version + 1`. No candidate -> events `slot_unfilled`, then `check_hotel_complete`.
   - `check_hotel_complete(p_hotel_id)`: every slot's current clip approved or slot unfilled -> enqueue `export_hotel` (dedupe key `export:{hotelId}:{n approved}`) and hotel status `reviewing` -> `exporting`.
2. **Reviser `replace:true` = same as QC reject** (calls `replace_clip_reel`).
3. **Category authority:** the job payload's category decides slot and file name; Inspector's category is advisory (logged, not stored over it).
4. **Job hardening (AIE-A, migration `20261206000005_job_hardening.sql`).** `complete_job` / `fail_job` take `p_worker` and only act when `status='running' and locked_by=p_worker` (else no-op returning false). Add `jobs.heartbeat_at` and RPC `touch_job(p_id, p_worker)`; job loop heartbeats every 30 s; `requeue_stale_jobs` uses `coalesce(heartbeat_at, started_at)` with 2 min timeout.
5. **Migrations during Phase 2:** apply new migrations with `supabase migration up` (never `supabase db reset`, which wipes data other agents are testing with). Only ORC runs `db reset`. Regenerate `packages/shared/src/db-types.ts` after adding a migration (`supabase gen types typescript --local`).
6. **Job handler contract** (AIE-A writes it first in `packages/shared/src/jobs/types.ts`):
   ```ts
   export type JobContext = { supabase: SupabaseClient; log: Logger; workerId: string; emit(kind: string, data?: object): Promise<void> };
   export type JobHandler<T extends JobType = JobType> = (job: ParsedJob<T>, ctx: JobContext) => Promise<void>;
   export function runJobLoop(opts: { runner: 'local' | 'cloud'; workerId: string; handlers: Partial<Record<JobType, JobHandler<any>>>; supabase: SupabaseClient; log: Logger; pollMs?: number; beforeClaim?: () => Promise<boolean> }): Promise<void>;
   ```
   Handlers throw `RetryableError` / `FatalError` (exported from the same file) to control retry.
7. **Auth (web):** signup disabled in config.toml (`[auth] enable_signup=false`); admin is seeded. Phase 5 must disable signup in the cloud project too.

## Amendments (Gate 2, 2026-12-06, approved by ORC)
8. `ListReelsPayload.handle` and `DownloadReelPayload.igCode` validated by `IgHandle` / `IgCode` regexes (path traversal / yt-dlp template injection fix). Codes may start with `-`; only ever used inside URLs or after a path prefix.
9. `complete_job` / `fail_job` take `p_worker` and return 0/1 rows (`.maybeSingle()`; null = lost the lock). `jobs.heartbeat_at` added.
10. Phase 3 migration `20261206000006_phase3.sql` (owner INT) adds: hotel completion decided in one place after `complete_job`; terminal hotel status for "nothing usable/approved"; views `hotel_summary` (per-hotel counts, coverage, approved x/10, cost) and `hotel_costs` (hotel_id, llm_calls, cost_usd from `events` kind `llm_call`); worker-only RPC grants revoked from `authenticated`; `apply_qc_action` takes user from `auth.uid()`.
