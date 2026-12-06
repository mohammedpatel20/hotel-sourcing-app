# Phase 3 QA report (P3.3 + P3.3a), 2026-12-06

All suites run on the local stack (Supabase 553xx, web docker `hsa-web` on :3100, `IG_SOURCE=fixture`, `LLM_MODE=replay`, `EXPORT_TARGET=local`). No live Instagram, no live Claude.

## Suite results

| Suite | Command | Result | Duration |
|---|---|---|---|
| Unit | `pnpm test` | 13 files, 115 tests pass | 5.4 s |
| Integration | `pnpm test:integration` | 6 files, 31 tests pass when the 3190 server is healthy; **job-loop "two loops never claim the same job" fails ~80 % of runs (deadlock, see Bugs)** | 4-22 s |
| Pipeline E2E | `pnpm test:pipeline` | 1 file, 3 tests pass | 28 s |
| Playwright mock | `pnpm --filter @hsa/web exec playwright test` | 5 pass | 22 s |
| Playwright real | `E2E_REAL=1 pnpm --filter @hsa/web exec playwright test` | 2 pass (`real.spec.ts`, new `real-pipeline.spec.ts`) | 33 s (routes pre-warmed) |
| Eval (replay) | `pnpm exec tsx eval/run.ts --agent finder\|scout\|inspector` | runs against real agent code | < 5 s each |

New this ticket: `tests/integration/api-import-limits.test.ts` (6 tests: raw body > 1.2 MB, csv > 1 MB, csv > 2000 rows, rows[] > 2000 all 413 with `details.{maxBytes,maxRows}`; nothing inserted; small import 201), `apps/web/e2e/real-pipeline.spec.ts`, real agent adapters in `eval/lib/agents.ts`.

## Real-pipeline UI E2E (`real-pipeline.spec.ts`)
Opens a hotel produced by `make pipeline-demo` (worker output, 7 pending clips), plays clip (signed URL 200, `video/*`, > 10 KB), Approve one (persists), Needs editing on another with a remark (a `revise_clip` job is queued), spawns the worker scoped by `JOB_HOTEL_IDS` until clip v2 exists (about 10 s), reloads and sees v2 pending with a working signed URL. It mutates the chosen hotel (newest `DEMO*` with >= 2 pending, or `REAL_PIPELINE_HOTEL_ID`), so run `make pipeline-demo` first and do not use the hotel kept for Mo. The test hotel I used was deleted; a fresh demo hotel `DEMOMXBSAER4` (7 pending clips) was left for Mo.

## Eval replay summary (NOT quality measurements)
Adapters now call the real `runFinder` / `runScout` / `runInspector` (+ `sampleFrames`, `coverGrid`). In replay with no recorded fixtures every call falls back to the agents' synthetic generators, so numbers below only prove the harness, wiring, schemas and media code work.
- finder (50 hotels): 50 calls, all synthetic, cost $0. Handle accuracy 13.3 % (4/30), chain-only handle matches 0/20. This reflects the synthetic "derive handle from hotel name" fallback; meaningless as quality.
- scout / inspector: all 40 label rows are TODO templates, so 0 scored. New `--smoke` flag generates synthetic 9:16 testsrc2 media for template rows to exercise the full path (6 rows: inspector keep accuracy 6/6 and scout 4/6 are synthetic artifacts). Smoke reports are written as `*-smoke.{md,json}`.
- Every report now carries a "NOT A QUALITY MEASUREMENT" banner unless `LLM_MODE=live` calls were actually made.

## Bugs / findings (for INT / FE)
1. **complete_job deadlock under concurrent workers** (INT, P3.1a): `tests/integration/job-loop.test.ts > two loops never claim the same job` fails in about 4 of 5 isolated runs with job error `RetryableError: complete_job failed: deadlock detected` (two loops complete jobs of the same hotel concurrently; `complete_job` now runs `check_hotel_complete`). In production the failed completion requeues the job and re-runs its handler. Suggest `pg_advisory_xact_lock(hashtext(hotel_id))` at the start of `complete_job`/`check_hotel_complete`, or consistent lock ordering. Test was passing before P3.1.
2. Import row limit counts the CSV header and trailing line: `lines = split("\n").length - 1`, so a CSV with a header plus 2000 data rows is rejected (max 1999 data rows). Minor; either fix the count or document "2000 lines".
3. Environment gotcha: two `next dev` processes from `apps/web` (mock Playwright on 3101 and the 3190 API server) share the host `apps/web/.next` and corrupt each other (`MODULE_NOT_FOUND`, API tests return HTML 500). Run them sequentially (the Docker web has its own `.next` volume). Run integration tests with only the 3190 server running.

## Flaky observations
- job-loop deadlock above (real bug, not test flake).
- Real Playwright: first compile of a route in the docker dev server takes 1-2 min; warm `/login`, `/`, `/hotels/x` first (config already has 60 s expect timeout, 90 s test timeout, 1 retry). No retries needed in the final run.
- `pnpm test:pipeline` and integration share one DB: do not run them while a worker or ig-runner is alive (race).

## Gaps for Phase 4
- Live runs need `ANTHROPIC_API_KEY` (eval `LLM_MODE=live`; `LLM_RECORD=1` would also seed `fixtures/llm` so replay stops falling back to synthetic).
- Mo's labels: `eval/reels.labels.csv` is 40 TODO rows; need real `reelCode`s with media in `eval/media/`, at least 10 per reject type (text, logo, stacked, faces) before the 85 % recall target means anything.
- Scout eval is per-reel (1-tile grid), not the 30-reel batch grid used in production; Finder verdict is not scored.
- Live Instagram (`IG_SOURCE=live`) and Google export (`EXPORT_TARGET=google`) remain untested; Docker prod web target unverified; full `supabase db reset` replay not run (forbidden here).
- Realtime UI path is covered only for hotel status; clip realtime after worker output is covered by reload.
