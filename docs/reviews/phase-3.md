# Phase 3 review (REV, Gate 3 + Phase 4 prep)

Verdict: **PASS WITH FIXES (no Must-fix open)**. No code or migration changes were needed from REV (no 000008, no db-types regeneration). No destructive docker/supabase command was run; only read-only `psql` against `supabase_db_hotel-sourcing-app`, and `make gate` (own temp servers on 3190/3191, both stopped by the gate).

Gates run: `pnpm typecheck` clean, `pnpm lint` clean, `pnpm test` 13 files / 115 tests pass, `make gate` FAIL 0 / PENDING 6.

## make gate table (logs/gate-20261206-172716)
| Status | Check | Detail |
|---|---|---|
| PASS | prereq node, pnpm, docker, supabase, ffmpeg, yt-dlp, instaloader, docker daemon | all found |
| PASS | supabase | running, REST reachable |
| PASS | typecheck / lint / unit | 8 s / 1 s / 6 s |
| PASS | integration tests | 9 s (job-loop deadlock test green) |
| PASS (retry) | pipeline e2e | first run failed: test timed out at 240 s because PostgREST/Kong returned "An invalid response was received from the upstream server" on many `claim_job` calls (Supabase gateway hiccup, see log); retry passed in 85 s |
| PASS | playwright mock smoke | 26 s |
| PENDING | live:anthropic-key, live:google-credentials, live:shared-drive-id, live:sheet-id | empty / unset |
| PENDING | live:eval-labels | 40 TODO rows in eval/reels.labels.csv (Mo) |
| PASS | live:chrome-profile | dir exists, login not verified |
| PASS | secrets:.env-ignored, secrets:no-secret-files | |
| PENDING | secrets:client-name | manual check |

## 1. Migrations 000006 / 000007

check_hotel_complete as the single decision point: correct. Verified by reading the current body (000007) and the DB: it is called only from `complete_job` (every non-export job with a hotel), `apply_qc_action` (approve) and `replace_clip_reel` (slot unfilled). Decision order is sound: pending -> reviewing; needs_editing, or any queued/running pipeline job (incl. `revise_clip`) -> wait; 0 approved -> `no_usable_clips`; else export with dedupe `export:{hotel}:{n}`. Idempotent, and terminal statuses (`exported`, `skipped`, `not_found`, `no_usable_clips`) are not touched. Gaps are listed as S1/S2 below.

Lock ordering after 000007 (no remaining deadlock path found):
- `check_hotel_complete` takes `pg_advisory_xact_lock(hotel)` first, then only reads (hotels without FOR UPDATE, clips_current, jobs), updates `hotels` (FOR NO KEY UPDATE, compatible with the FK KEY SHARE taken by `events` inserts), inserts jobs/events. It never takes a clip or reel row lock.
- `apply_qc_action` / `replace_clip_reel`: clip row -> reel rows -> (advisory only in the approve and unfilled paths). `complete_job`: job row -> advisory. `fail_job`: job row only. `claim_job`: skip locked. No cycle: the advisory lock is always acquired last and its holder never waits on a clip/reel/job row held by another transaction. Worker REST updates of hotels/clips are single-statement autocommit and cannot hold a lock while waiting for the advisory lock.
- In read committed, a transaction updates its clip row before acquiring the advisory lock, so two last-approvals racing serialize and the second one sees both approvals; a double export is also prevented by the dedupe key.

Grants (verified against pg_proc ACLs and pg_class, not only the SQL text):
- Worker-only RPCs (`claim_job(text,text,uuid[])`, `complete_job`, `fail_job`(6 args), `touch_job`, `requeue_stale_jobs`, `pause_runner_jobs`, `replace_clip_reel`, `check_hotel_complete`, `log_hotel_status`, `log_job_event`): execute only for postgres + service_role. anon and authenticated have none. Old 2-arg `claim_job` and old `fail_job` overloads are dropped (no stale grantable overloads left).
- authenticated: `enqueue_job`, `retry_job`, `apply_qc_action` only (anon: none). `set_updated_at` trigger fn is executable by all, harmless.
- Views `clips_current`, `hotel_summary`, `hotel_costs` have `security_invoker=true`; anon has no grant on the two new views and RLS (policy `admin_all` for role authenticated only) blocks anon on the base tables.
- `apply_qc_action`: user = `coalesce(auth.uid(), p_user only if auth.role()='service_role')`. A signed-in user can no longer spoof `p_user`. Good.
- Can an authenticated user enqueue arbitrary job types/payloads via `enqueue_job`? **Yes** (any type, runner, payload, dedupe key; also `retry_job` on any job). **Acceptable, not Must-fix**, because the same user already has full write on `jobs`, `clips`, `hotels` through the `admin_all` RLS policy (`using true`) and PostgREST, so the RPC grants add no capability; the only boundary is "authenticated == admin", which holds while signup is disabled (local `enable_signup=false`; cloud must replicate, RUNBOOK Phase 5). Worker handlers re-validate payloads with zod (Phase 2 M1), so a forged payload cannot traverse paths or inject flags. See S4 for the hardening to do before any non-admin user exists.

## 2. Findings

Must-fix: none.

Should-fix (max 20; status "open" unless noted):

| # | Where | Issue | Status |
|---|---|---|---|
| S1 | supabase/migrations/20261206000007_hotel_lock_fix.sql:11 (+ loop.ts:174-195, fail_job in 000006) | `check_hotel_complete` only runs from `complete_job`/QC. When the last active job of a hotel ends as **permanently failed** (fail_job final branch, or `requeue_stale_jobs` exhausting attempts), nothing re-evaluates the hotel: it stays `sourcing`/`reviewing` with approved clips and never exports (and a failed job is not "active", so a later QC action would export without that slot, silently). Fix: call `check_hotel_complete` in `fail_job` final-failure branch (and in requeue_stale_jobs failed branch) or surface via `failed_jobs` badge + retry (already visible in hotel_summary.failed_jobs). Acceptable for the pilot if Mo watches the Jobs page. | open |
| S2 | 000006 check_hotel_complete | An exhausted `export_hotel` failure leaves hotel `exporting` forever; Retry on the Jobs page fixes it (retry_job). Document in RUNBOOK. Not a data-loss issue. | open |
| S3 | 000004 replace_clip_reel:38-41 | `select ... from reels ... limit 1 for update` under READ COMMITTED: two concurrent rejects in the same hotel+category can both target the same candidate; the loser re-checks the row after lock wait and can return no row although other candidates exist, producing a spurious `slot_unfilled` (and then possibly `no_usable_clips`). Use `for update skip locked` or take the per-hotel advisory lock at the top of replace_clip_reel. Low probability with one admin. | open |
| S4 | supabase 000001 policies (`admin_all ... using true`) | Any authenticated user has full table write (jobs, clips, hotels, runners, events), so the RPC revocations (S2 of phase 2) do not stop a malicious signed-in user. Fine for a single admin with signup off; before any second user/client login, replace with read-only policies + RPC-only writes. | open (Phase 5 gate) |
| S5 | Makefile:6-7,22-23, docs/RUNBOOK.md (`make up RESET=1`, `make reset`) | `supabase db reset` is exposed as a make target. It only affects this project (cwd) and is documented as destructive, but agents must never run it (CONTEXT). Consider requiring `CONFIRM=1` and running `make backup` first inside the target. | open |
| S6 | Makefile:19 | `make down` does `pkill -P $(cat logs/ig-runner.pid)` + `kill` without checking the pid still belongs to ig-runner; after a reboot a stale pid file can point to an unrelated process. Check `ps -p $pid -o command=` contains `ig-runner` first. | open |
| S7 | apps/worker/src/agents/scout.ts:78 | Scout maxTokens `min(4000, 200 + 40n)` unchanged (Phase 2 S8). Verify on first live call, consider 60/reel. | open (live verification) |
| S8 | packages/shared/src/exporters/google.ts:25,29 | `shareAnyoneReader` unchanged (Phase 2 S9); Mo must confirm before first Google export. | open |
| S9 | tests/e2e-pipeline/full-chain.test.ts:53 + gate.sh `run()` | Pipeline e2e fails whole when the Supabase gateway returns 502-style "invalid response from upstream" (seen once in this gate). The gate's single retry hides it. Consider a preflight health ping or marking it as an environment failure. Also `listHotels` limit(5000) is capped silently by `max_rows = 1000` (supabase/config.toml:18); fine for batch 1 (hundreds), page it before > 1000 hotels (apps/web/lib/db/hotels.ts:16). | open |
| S10 | worker `ensureReplaced` (apps/worker/src/handlers/clip_common.ts:120) | No dedicated test for the S1 crash window fix (the restart-test exercises kill -9 mid cut, not between rejected insert and replace). Add a unit/integration test: insert a rejected clip with a non-discarded reel, run the handler, expect `replace_clip_reel` effect. | open |

Other checks (no issue): import limits now 413 with the header off-by-one fixed (apps/web/app/api/hotels/import/route.ts:20-24); `/api/costs` and `/api/hotels` read `security_invoker` views; all API routes still go through `route()` (getUser per request); `hotel_summary`/`.or()` search stripping `%,()*` is adequate for a single admin; no `dangerouslySetInnerHTML`; keepAttempt cannot spin (claim +1, fail -1, delay honoured, breaker delay from `paused_until`).

## 3. Phase 2 Should-fix status

| # | Item | Status | Evidence |
|---|---|---|---|
| S1 | crash window rejected clip not replaced | FIXED (untested, see S10) | `ensureReplaced` clip_common.ts:120, used at inspect_and_cut.ts:27 and clip_common.ts:95; guarded by reel.discarded so it runs once |
| S2 | worker RPCs granted to authenticated; p_user caller-supplied | FIXED | ACLs queried from pg_proc (above); apply_qc_action uses auth.uid() (000006) |
| S3 | EventKind enum missing kinds | FIXED | packages/shared/src/schemas/enums.ts:46-50 includes slot_unfilled, reel_replaced, clip_created, reels_listed, reel_downloaded, hotel_exported |
| S4 | all-unfilled hotel never terminal / no `exporting` | FIXED | 000006 statuses + `no_usable_clips`; residual failure path see new S1/S2 |
| S5 | web container gets all secrets | FIXED | docker-compose.yml:15-23 explicit `environment:` (URL, anon keys, log vars only); `apps/web/lib/supabase/admin.ts` deleted, no `SERVICE_ROLE` reference in apps/web; .dockerignore excludes `.env*` |
| S6 | IS_MOCK ignores NODE_ENV | FIXED | apps/web/lib/ui/mock-mode.ts:1 |
| S7 | unbounded import | FIXED | route.ts 413 limits (1 MB, 2000 rows), 6 integration tests |
| S8 | thinking param / Scout max tokens | OPEN | needs the first live call (new S7) |
| S9 | shareAnyoneReader | OPEN | needs Mo's decision (new S8) |
| S10 | listHotels O(table) | FIXED | hotels.ts uses `hotel_summary` view; residual 1000-row cap (new S9) |
| S11 | advanceStatus skipped on early return | FIXED | status decided by check_hotel_complete after complete_job (inspect_and_cut.ts:28 comment; 000006) |
| S12 | console.log in eval CLI | OPEN (accepted) | not app code |

## 4. Ops scripts safety
- `scripts/ops/gate.sh`: only touches ports 3190/3191; if 3190 is already served it reuses it and does not stop it; cleanup kills only its own `next dev` PID and its children (`pkill -P $WEB_PID`). Reads `supabase status` of the cwd project only. No docker mutations, no rm. PASS.
- `scripts/ops/backup.sh`: `docker exec` of `pg_dump` in `supabase_db_hotel-sourcing-app` only (name hard-coded), writes to `backups/`, prints (does not delete) old backups. PASS.
- `scripts/ops/restart-test.ts`: kills only child processes it spawned (`procs[victim].kill`), own test hotels, no docker, cleans only its rows/objects. PASS.
- `scripts/dev/pipeline-demo.sh`: kills only its own two PIDs, scoped by `JOB_HOTEL_IDS`, no rm. PASS.
- Makefile: `docker compose down` without `-v` (project `hsa`), `supabase stop` only for the cwd project. See S5/S6 above.

## 5. Secrets
- Compose web env contains no service-role, Anthropic or Google variable (only worker has `env_file`). PASS.
- `.gitignore` covers `.env`, `.env.*`, `backups/`, `logs/`, `*.log`, `*.har`, `session-*`, `service-account*.json`, `credentials*.json`, `cookies*.txt`; `git check-ignore` confirmed in gate. `.dockerignore` excludes `.env*`, `logs`, `exports`.
- RUNBOOK: keys go in `.env` (never commit), Google JSON path outside the repo; nothing tells the user to paste keys into chat. The local login `admin@local.test / admin12345` is documented (local only; Phase 5 checklist says create the cloud admin through the dashboard, keep that line as is).
- Client name: not checked here beyond the gate's manual item (still PENDING).

## Ready for Phase 4 live pilot?
- [x] typecheck, lint, 115 unit tests, integration, pipeline e2e (on retry), Playwright mock all green.
- [x] Deadlock fix verified (integration job-loop green; lock analysis above); restart safety tested (phase-4-prep.md).
- [x] Worker RPCs revoked from authenticated; web has no service secrets.
- [ ] `ANTHROPIC_API_KEY` set in `.env` by Mo (not via chat); first live hotel only, check cost on Jobs page vs 0.50 USD target; verify Scout truncation (S7) and thinking params.
- [ ] Chrome logged in to the sourcing Instagram account; `IG_SOURCE=live` on one hotel first; confirm instaloader listing shape against `toListing` (silent drop of malformed codes).
- [ ] Mo's 40 eval labels (>= 10 per reject type) before trusting the 85 % recall number; run `make backup` before the pilot.
- [ ] Decide S1 (failed final job leaves hotel stuck): either accept and watch the Jobs page `failed_jobs`, or ship migration 000008 first.
- [ ] Client-name manual check done.
- Not needed for the pilot but required before Phase 5: S4 (RLS), S8 (Google sharing), signup disabled in cloud.
