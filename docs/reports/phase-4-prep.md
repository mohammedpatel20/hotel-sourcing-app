# Phase 4 prep (OPS): P4.0 gate, P4.2 clean clone + restart safety

Date 2026-12-06. No live Instagram, Claude or Google calls were made.

## P4.0 `make gate` (scripts/ops/gate.sh)
Runs 8 groups in order, prints a PASS/FAIL/PENDING table, exits non-zero only on FAIL; a failing step is retried once and the retry is recorded in the table. Logs per step in `logs/gate-<time>/`. It starts a temporary `next dev` on port 3190 for integration tests (reuses and leaves alone a server already on 3190) and Playwright on 3191 (not QA's 3101). `GATE_SKIP_SLOW=1` marks the slow steps FAIL/skipped.

Last run (second run; whole gate about 1.5 min):
| Status | Check |
|---|---|
| PASS | prereq node, pnpm, docker, docker daemon, supabase, ffmpeg, yt-dlp, instaloader |
| PASS | supabase running, REST reachable |
| PASS | typecheck (10 s), lint (2 s), unit 115 tests (7 s) |
| PASS | integration (25 tests), pipeline e2e (30 s), Playwright mock smoke (23 s) |
| PENDING | ANTHROPIC_API_KEY empty; GOOGLE_APPLICATION_CREDENTIALS unset; GOOGLE_SHARED_DRIVE_ID empty; GOOGLE_SHEET_ID empty; eval/reels.labels.csv has 40 TODO rows (Mo) |
| PASS | Chrome profile dir exists (login not verified, no IG request) |
| PASS | .env ignored; no service-account/cookie/HAR/session files tracked or unignored |
| PENDING | client name check: manual |

Flakiness (recorded): first run failed integration twice. `tests/integration/job-loop.test.ts > two loops never claim the same job` hits `complete_job failed: deadlock detected` (Postgres deadlock when two workers complete jobs of the same hotel at the same time; 2 of 3 standalone reruns failed, later runs passed). Not a Supabase 502 and not caused by QA runs (my own processes only). It is a real concurrency bug in `complete_job` -> `check_hotel_complete` (lock order job row / hotel row / other job rows). Effect in production: one job fails with RetryableError and is retried after 30 s (self-heals, wasted work). Owner INT/BE: take locks in a fixed order (lock hotel row first in `complete_job`, or `pg_advisory_xact_lock(hashtext(hotel_id))`) and/or retry on SQLSTATE 40P01 inside the loop. Not fixed here (migrations are frozen/out of my area).

## P4.2a clean clone
`git ls-files -co --exclude-standard | rsync --files-from=-` into a scratch dir (1.9 MB, no ignored files: no .env, node_modules, fixtures/reels/*.mp4, eval/media). In the copy: `pnpm install --frozen-lockfile` OK (354 packages, from the local pnpm store), typecheck OK (4 projects), lint OK, unit 13 files / 115 tests OK. So nothing depends on ignored/local files for static checks and unit tests (fixture mp4s are regenerated on demand by the fixture IG source). Not done: a second Supabase (project_id collision), so `make up` and integration from the clone were not run.

## P4.2b restart safety (scripts/ops/restart-test.ts)
Own test hotel per scenario (ig_hint hotelmi), worker + ig-runner natively with JOB_HOTEL_IDS, fixture IG, replay LLM, local export. Verified no compose worker was running.

| Scenario | kill -9 at | Orphan state | Requeued after | Hotel complete after kill | Result |
|---|---|---|---|---|---|
| worker | inspect_and_cut running (+4.3 s) | job `running`, attempts 1, lease held by dead pid | 122 s (`requeued: stale lock`, 2 min heartbeat timeout + 60 s sweep on the restarted worker) | 126 s | job done, attempts 2; 7 clips = 7 picked reels; 0 duplicate (category,slot,version); max 1 clip per reel |
| ig-runner | download_reel running (+6.0 s) | job `running`, attempts 1 | 122 s (reclaimed by the restarted runner) | 124 s | job done, attempts 2; 7 raw files, 7 clips, no duplicates |

Both test hotels, their storage objects and runner rows were deleted afterwards (verified 0 rows left). Observation: a crash costs about 2 minutes of idle time before work resumes; acceptable. The lease is only recovered after the heartbeat timeout even if the process restarts at once; lowering `STALE_TIMEOUT` is not recommended (a long ffmpeg/LLM step must not be stolen: heartbeat is 30 s).

## Other
- `make backup` / `scripts/ops/backup.sh`: gz pg_dump of public schema from this project's db container into `backups/` (added `backups/` to .gitignore).
- `docs/RUNBOOK.md` written (daily ops, breaker, retries, live mode, backup/restore, Phase 5 checklist with S2/S5/S9, signup off).
- Chrome profile check could not look inside the directory from the sandbox; only existence is tested by design.
