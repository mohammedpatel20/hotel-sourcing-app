# HANDOFF.md

Each agent appends one entry (5 to 10 lines) when a ticket is done. Next agents read entries, not transcripts.

## ORC | Phase 0 | 2026-12-06
- Wrote `docs/CONTEXT.md` (rules, stack, env names, logging standard), `docs/ADR-001-instagram-access.md`, `docs/TASKS.md`, this file, `docs/logs/DEVLOG.md`.
- Machine: macOS, Node 24, pnpm 12, Docker running, Supabase CLI 2.75, ffmpeg 9, Python 3.9 (instaloader/yt-dlp via brew).
- Open: live API keys (Anthropic, Google) not yet provided; everything must work in fixture/replay/local modes first.

## P1.5 QA: eval ground truth (done)
- `eval/hotels.ground-truth.json` (50 hotels) built by `pnpm exec tsx eval/build-ground-truth.ts` from data CSVs (hand-written CSV parser, no deps). Verdicts: go 8, skip 16, not_found 6, null 20 (all chain-only). accountType: hotel 24, chain 20, none 6.
- `eval/reels.labels.csv` (40 template rows, `TODO_MO`) + `reels.labels.schema.md`; Mo fills real reel codes. Weak per-type counts: aim >= 10.
- `eval/README.md` explains metrics/targets; `eval/run.ts` comes in P2.8.
- Test: `pnpm exec vitest run eval` (4 pass).
- Open: H062 is verdict go with 4 good reels (<5 threshold); chain-only hotels have no verdict.

## ARC | P1.1-P1.3 | 2026-12-06
- DB: `supabase/migrations/2026120600000{1_schema,2_job_functions,3_storage_realtime}.sql`, `supabase/seed.sql` (admin@local.test / admin12345, hotels H007..H039). Enums = text + CHECK (mirrored in `schemas/enums.ts`); categories stored as slugs (Views, Unique, Rooms, FnB, Surroundings, Amenities). View `clips_current` = latest version per slot.
- Job RPCs: enqueue_job (dedupe), claim_job (setof -> `.maybeSingle()`), complete_job, fail_job(p_retry_delay_seconds, p_retry), retry_job, requeue_stale_jobs, pause_runner_jobs; all write `events`. Granted to authenticated + service_role, not anon.
- Shared: `packages/shared/src/{schemas/*,rules.ts,logger.ts,instagram/types.ts,exporter.ts,db-types.ts,index.ts}`, prompts in `src/prompts/`. Use `enqueueArgs(spec)` + `parseJob(row)` for jobs; `storagePath.*` + `clipFileName()` for paths.
- API contract: `docs/API.md` (routes, QC side effects, RPC table, storage paths).
- Test: `pnpm --filter @hsa/shared typecheck`; `pnpm exec vitest run packages/shared` (26 tests). DB: `supabase start && supabase db reset`, sign in via `POST :54321/auth/v1/token?grant_type=password`.
- Open: Supabase default ports 54321-54324 are taken by another local project (`gtmhero`), so this project's stack is NOT running; ORC/OPS: stop it (`supabase stop --project-id gtmhero`) or move ports in config.toml. Validated on a scratch copy with alt ports, then stopped.
- Open (OPS): `eslint` crashes: typescript-eslint 8.74 does not support TypeScript 7.0.

## OPS | P1.4 | 2026-12-06
- Built: vitest.config.ts (unit/integration projects; `pnpm test` = unit), eslint.config.js, apps/web minimal Next config (next.config.mjs, css.d.ts, next-env.d.ts), placeholder worker/ig-runner mains (pino direct; TODO AIE swap to shared logger), Dockerfiles, docker-compose.yml (project `hsa`, containers hsa-web/hsa-worker), .env.example, Makefile, scripts/dev/*, launchd plist, docs/SETUP.md.
- Ports: Supabase moved to 553xx (api 55321, studio 55323, mail 55324); web host port 3100 (3000 is another app). Analytics disabled in config.toml (vector docker.sock mount fails under Colima).
- next.config is .mjs because next.config.ts needs the TS JS API (Next 15 + TS7 failed; may work now with TS 5.9).
- Run: `make up` (`RESET=1` to reseed), `make verify`, `make logs`, `make down` (no -v). Supabase left running and reset with ARC's migrations.
- Open: prod web Docker target (`--target prod`) unverified after TS pin; integration tests dir empty.

## QA | P2.8 | 2026-12-06
- `eval/lib/csv.ts` (pure parser; `build-ground-truth.ts` is now the only writer of the ground-truth JSON; test no longer rewrites it). `eval/lib/metrics.ts` (scoring, label-slug -> rule-code map), `eval/lib/agents.ts` (AgentFn types + dummy adapters), `eval/run.ts`.
- Run: `pnpm exec tsx eval/run.ts --agent finder|scout|inspector [--limit N]`; reports in `eval/reports/{date}-{agent}.{md,json}`. Scout/Inspector need `eval/media/{reelCode}.mp4` and non-TODO label rows (currently all 40 rows are template, so 0 scored).
- Docs: `docs/QA.md` (test layers/modes). Skeleton: `tests/e2e-pipeline/full-chain.test.ts` (`describe.skip`, not in a vitest project yet).
- Tests: `pnpm exec vitest run eval` (8 pass).
- Open: eval uses DUMMY adapters; `apps/worker/src/agents` did not exist yet. Wire real runFinder/runScout/runInspector in `eval/lib/agents.ts` + `run.ts` (marked TODO). Finder verdict is not scored (needs Scout stage). Label slugs differ from rule codes (stacked/lowquality/fades/wronghotel); mapped in metrics.ts, consider aligning the schema doc. `pnpm test:integration` / web `e2e` scripts were not verified to exist in package.json.

## BE | P2.1 + P2.2 | 2026-12-06
- Migration `20261206000004_qc_action.sql` (applied via `migration up`, db-types regenerated): `apply_qc_action(p_clip_id,p_action,p_rating,p_remark,p_user)` -> jsonb `{clip, enqueued_job_id}`; `replace_clip_reel(p_clip_id,p_reason)` -> job uuid|null (also marks needs_editing/pending clip rejected; worker calls it for Reviser `replace:true`); `check_hotel_complete(p_hotel_id)` -> export job uuid|null. Errors: `P0002` not found, `HS409` conflict. Hotel stays `reviewing` (no `exporting` status exists in the CHECK); export handler sets `exported`.
- Export trigger: no pending/needs_editing current clips, no queued/running find/list/scout/download/inspect jobs, >=1 approved; dedupe `export:{hotelId}:{nApproved}`.
- Web: `apps/web/lib/supabase/{server,client,admin,config}.ts` (cookie name fixed `sb-hsa-auth`), `middleware.ts` (redirect to /login, API 401 JSON), `lib/server/http.ts` (`route()` wrapper, ApiError mapping, logging), `lib/db/*`, all 9 routes in `app/api/**`. Signed URLs are rewritten to NEXT_PUBLIC_SUPABASE_URL origin (Docker). Responses are zod-validated outside production.
- Exporters: `@hsa/shared/exporters/index` `getExporter(target?)` (EXPORT_TARGET); `LocalExporter` (EXPORT_DIR/{portalId}/, submission.csv one row per hotel); `GoogleExporter` + `google/{auth,drive,sheets}` (env GOOGLE_APPLICATION_CREDENTIALS, GOOGLE_SHARED_DRIVE_ID, GOOGLE_SHEET_ID; unit-tested with mocks only, never run live). Handler `apps/worker/src/handlers/export_hotel.ts` (`handleExportHotel`): sets clips.drive_url, hotel `exported`, emits `hotel_exported` + `export_done` event.
- Test: `pnpm exec vitest run --project unit packages/shared/test/exporters.test.ts`; integration needs Supabase + web dev server: `cd apps/web && set -a && . ../../.env && set +a && pnpm exec next dev -p 3190` then `pnpm exec vitest run --project integration tests/integration/qc-action.test.ts tests/integration/api-*.test.ts` (API_BASE overrides URL).
- Open: `pnpm lint` fails on others' files (eval/run.ts no-useless-assignment, jobs/loop.ts unused Logger). apps/web typecheck had FE errors earlier (missing `@/mocks/browser`, jobs/page.tsx index). Export handler imports `@hsa/shared/jobs/types` (no `jobs` index export yet). QC route needs clip `storage_path` (409 otherwise). Google export untested live; sheet uses first tab, header written if empty.

## AIE-B | P2.5 + P2.6 | 2026-12-06
- Media `apps/worker/src/media/`: `probe`, `coverGrid(images, cols, 256)`, `sampleFrames(path, pcts, width)` (labels drawn in JS with a bitmap font: local ffmpeg has no drawtext), `trim`/`encode` (one pass trim+concat+scale to 1080x1920 or 720x1280, CRF 22->28 until <10 MB), `checkSpec`. `SpecError extends FatalError` for landscape / non-9:16 / <720p (handlers turn it into a reject, no LLM call).
- Agents `apps/worker/src/agents/`: `llm.ts` `callLlm` (replay key sha256(model+system+user+image hash) -> `fixtures/llm/{agent}/{key}.json`; miss -> synthetic generator + warn `llm_replay_miss`; live: rules.md + agent prompt as 2 cached system blocks, base64 JPEG, structured outputs `output_config.format`, effort low, thinking off, zod + checkCuts validation, 1 corrective retry; `LLM_RECORD=1` saves). Every call logs + emits `llm_call` (tokens, cache, costUsd, durationMs; replay cost 0). Scout batches 30 covers/grid; Inspector/Reviser use 9 frames (dense at ends), 256 px tiles.
- `quota.ts` `allocate()`: usable = has category; rank clean > score > input order; pick_rank 1..n per category, rank<=quota picked (slot=rank), rest backups; no redistribution; go if usable>=5.
- Handlers: find_account, scout_reels (skips already-scouted reels on retry), inspect_and_cut, revise_clip; `handlers/index.ts` `cloudHandlers` incl. BE's export_hotel; `main.ts` loads repo `.env`, runs `runJobLoop` runner cloud. Paths: storagePath.clip/grid (grids `scout_N`, `inspect_{code}_v{n}`, `revise_{code}_v{n}`).
- Inspector reject / bad source: inserts a `clips` row `qc_status='rejected'`, `remark='auto: <reason>'`, then `replace_clip_reel` (needs a clip id). New event kinds: `clip_created`, `hotel_status`.
- Cost estimate (Sonnet 5.5 $2/$10, Haiku 5.5 $0.10/$0.50, system ~1.1k tokens cached): Finder ~$0.0002; Scout ~$0.022 per 30-reel grid (~5k in, ~1k out) -> ~$0.045 for 60 reels; Inspector ~$0.0045/call x ~13 -> ~$0.06; Reviser ~$0.0045 each. Go hotel ~$0.11, skip hotel ~$0.045 (target <$0.50). Confirm with a live run.
- Test: `pnpm exec vitest run apps/worker` (35 tests: media with testsrc2 clips, quota, agents replay/live-fake, handlers on an in-memory Supabase fake).
- Open: (1) `@hsa/shared/jobs` bare import does not resolve (exports `./*` -> `src/jobs.ts`); worker uses `@hsa/shared/jobs/{types,loop,client}`; add `"./jobs": "./src/jobs/index.ts"`. (2) `replace_clip_reel` -> `check_hotel_complete` returns null while the calling inspect_and_cut/revise job is still `running`, so a hotel whose last slot ends unfilled never exports; loop or SQL must re-check after the job completes. (3) Replay keys include JPEG bytes; fixtures recorded with one ffmpeg build may miss on another (synthetic fallback). (4) Finder gets no candidates (cloud cannot query IG); seed hotels have no ig_hint, so offline the synthetic Finder derives a handle from the name.

## AIE-A | P2.3 + P2.4 | 2026-12-06
- Jobs: import from `@hsa/shared/jobs/index` (`./*` export map; ORC: add `"./jobs"`/`"./instagram"` subpaths to shared package.json): `runJobLoop`, `RetryableError`, `FatalError`, `JobHandler`, `JobContext`, `ParsedJob`, `createServiceClient()`, `classifyError`. Backoff 30/60/120 s (`30*2^(attempts-1)`, cap 1 h); zod/Fatal = no retry; unknown = retry. Heartbeat `touch_job` 30 s, runners upsert 15 s (`runners.id = workerId`), `requeue_stale_jobs('2 minutes')` every 60 s; SIGINT/SIGTERM finish the current job.
- Migration 000005: `complete_job(p_id,p_worker)` / `fail_job(p_id,p_worker,p_error,p_retry_delay_seconds,p_retry)` now return setof (use `.maybeSingle()`, null = lease lost); `touch_job`, `jobs.heartbeat_at`. API.md RPC table still shows old signatures (ORC/ARC update).
- IG: `@hsa/shared/instagram/index`: `createInstagramSource(IG_SOURCE)`, `FixtureInstagramSource` (fixtures/ig/{handle}.json; synthesizes fixtures/reels/{code}.mp4 if missing; covers as file:// URLs), `LiveInstagramSource` (instaloader `--load-cookies chrome`, fallback yt-dlp; download yt-dlp `--cookies-from-browser chrome`), `mapIgError`, `IgThrottle` (delay, budget, 3 h breaker via pause_runner_jobs + runner_paused/runner_resumed events).
- Fixtures: hotelmi (H020, seeded), restdetailhuahin (H049), shibuya_excel_hotel_tokyu (H089). Regenerate mp4s/covers: `pnpm exec tsx fixtures/ig/make-synthetic-reels.ts`.
- Run: `IG_SOURCE=fixture pnpm --filter @hsa/ig-runner start` (loads repo .env; runner id `ig-runner-<host>[-fixture]`, override `IG_RUNNER_ID`). Enqueue: `pnpm exec tsx scripts/dev/enqueue.ts list_reels '{"portalId":"H020","handle":"hotelmi"}'`.
- Paths: covers `frames/{portalId}/covers/{code}.jpg` (storagePath.cover), raw `raw/{portalId}/{code}.mp4`; reels.cover_url only stores http(s) URLs.
- Open: `createLogger().child(a).child(b)` drops `a` (logger.ts child override is bound to the root logger); the loop works around it, handlers calling `ctx.log.child()` lose jobId etc. Breaker trip consumes a job attempt (3 trips -> failed). instaloader listing is untested live (no live calls made).

## FE | P2.7 | 2026-12-06
- Built: `apps/web/app/{login,(app)/page,(app)/hotels/[id],(app)/review,(app)/jobs}`, `components/**` (ui/, clip-card, import-dialog, nav), `lib/api-client` (typed wrapper per API.md route, zod-parsed), `lib/ui/{auth,realtime,use-resource,qc,format}`, `mocks/{data,handlers,browser}` (MSW, 3 hotels, 13 clips, failed jobs), `e2e/smoke.spec.ts`, `playwright.config.ts`.
- Mock mode: `NEXT_PUBLIC_API_MOCKS=1` (MSW worker in `public/mockServiceWorker.js`, sample video `public/mock/sample.webm`). Login only sets cookie `hsa_mock_auth`. Realtime is a no-op in mock mode; real mode subscribes hotels/clips/jobs/runners via `lib/supabase/client`.
- Keys: A/E/R, 1-5, J/K. E/R with empty remark focuses the remark box; Enter there submits. Optimistic with per-clip rollback + toast; 409 triggers refetch.
- Test: `pnpm --filter @hsa/web exec playwright test` (needs 3100 free; `E2E_PORT=3101` to override). 1366x768 desktop + 390px mobile.
- Edited OPS file `apps/web/next.config.mjs`: webpack alias `msw/browser` -> false for the server bundle (msw exports `node: null`).
- Open (BE): `middleware.ts` redirects to /login / throws without Supabase env, so mock mode only works if middleware bypasses when `NEXT_PUBLIC_API_MOCKS === "1"` (also let `/mock/*.webm` through the matcher). I validated e2e on a temp copy without middleware.
- Open (API gaps): no route for per-hotel LLM cost (events llm_call) -> Jobs page shows placeholder; IG daily budget not in `RunnerRow` (uses `NEXT_PUBLIC_IG_DAILY_BUDGET`, default 300); `/api/hotels` has no verdict filter (filtered client-side).

## P3.2 FE-INT (web real mode)
- listHotels from `hotel_summary` (server-side status/verdict/q), `GET /api/costs` (`lib/db/costs.ts`, `lib/schemas.ts`), cost column on hotels + jobs pages, runner budget from `runners.daily_budget`, `p_user` dropped. API.md "Phase 3 additions".
- S5: compose web has explicit `environment:` (no service-role/Anthropic keys; verified in container). S6: IS_MOCK needs NODE_ENV!=production. S7: import 413 over 1 MB / 2000 rows (route + UI toast). `lib/supabase/admin.ts` deleted.
- Playwright: mock project defaults to port 3101 (own dev server, `E2E_PORT`); `E2E_REAL=1 pnpm exec playwright test` runs `e2e/real.spec.ts` against http://localhost:3100 (docker web). It seeds its own hotel/clip with the service role (reads root .env), cleans up after.
- Verified real: login, list, realtime refetch on SQL update, signed clip URL 200, approve persists. First compile in the docker dev server is slow (~1.5 min), hence long real timeouts.
- Open: `counts.reels/picked` are 0 in list (not in view). 413 not covered by an automated test.

## INT | P3.1 | 2026-12-06
- Migration `20261206000006_phase3.sql` (applied, db-types regenerated): `check_hotel_complete` = single hotel decision, re-run by `complete_job` for every non-export job (P3.1a/S4/S11); statuses `exporting`, terminal `no_usable_clips`; views `hotel_summary`, `hotel_costs` (security_invoker); worker RPCs service-role only, `apply_qc_action` user = auth.uid(); `fail_job(p_keep_attempt)` (IG breaker/budget, P3.1f); `claim_job(p_hotel_ids)` scope; `runners.daily_budget`. API.md RPC table + Views section updated.
- Code: S1 retry-safe auto-reject (`ensureReplaced` in worker clip_common); fixture IG fallback `fixtures/ig/default-listing.json`; EventKind complete; imports `@hsa/shared/{jobs,instagram,exporters}`; warn+count for dropped IG codes; worker/ig-runner honour `JOB_HOTEL_IDS`; ig-runner writes daily_budget.
- Tests: `pnpm test:pipeline` (tests/e2e-pipeline/full-chain.test.ts, ~60 s: 3 hotels, rework, reject->replacement, skip, unfilled slot -> export, cleans up), `tests/integration/phase3.test.ts`. Integration needs web on 3190 for api-* tests.
- Demo `make pipeline-demo` (scripts/dev/pipeline-demo.sh): DEMO hotel @hotelmi -> 7 pending clips in ~21 s (go, coverage 0.7, 9 LLM calls $0; find 1, list 1, scout 1, download 7, inspect 7). Demo hotel is kept for QC in the UI.
- Open: worker/test loops would race with any other running worker on the shared DB (claim scope only limits ours); offline runner rows (demo/test/smoke) accumulate in `runners`; permanently failed jobs don't block export (consistent with apply_qc_action); full `db reset` from scratch not re-run (000006 verified via begin/rollback replay).

## OPS | P4.0 + P4.2 | 2026-12-06
- Built: `scripts/ops/gate.sh` (`make gate`: prereqs, supabase, typecheck/lint/unit, integration on temp web :3190, pipeline, Playwright mock :3191, live-readiness PENDING, secrets hygiene; retries a failing step once; logs `logs/gate-*`), `scripts/ops/restart-test.ts` (kill -9 worker/ig-runner mid-job), `scripts/ops/backup.sh` (`make backup`, `backups/` gitignored), `docs/RUNBOOK.md`, `docs/reports/phase-4-prep.md`.
- Results: gate 0 FAIL / 6 PENDING (keys, Google ids, 40 TODO labels, client-name manual). Clean clone: install/typecheck/lint/115 unit green. Restart: stale job requeued ~122 s after kill, completes, no duplicate clips (worker and ig-runner).
- Open (INT/BE): `complete_job`/`check_hotel_complete` can deadlock when two workers complete jobs of one hotel concurrently (`deadlock detected`, flaky `job-loop.test.ts` "two loops never claim the same job"); fix lock order or retry on 40P01. Job self-retries after 30 s so production impact is small.
- Open: gate cannot verify the Instagram login in Chrome (by design); integration from a clean clone (needs a second Supabase) not run.

## QA | P3.3 + P3.3a | 2026-12-06
- Eval: `eval/lib/agents.ts` calls real runFinder/runScout/runInspector (+ sampleFrames/coverGrid); `eval/run.ts` `--smoke` (template rows + synthetic media). Replay/synthetic output is NOT a quality number (banner in reports); live needs ANTHROPIC_API_KEY + Mo's labels.
- New tests: `tests/integration/api-import-limits.test.ts` (413 paths), `apps/web/e2e/real-pipeline.spec.ts` (play/approve/needs-edits -> worker -> v2; run `make pipeline-demo` first; mutates that hotel). playwright.config real project matches `real(-pipeline)?.spec.ts`.
- Report: `docs/reports/phase-3-qa.md` (counts, durations, gaps). Demo hotel DEMOMXBSAER4 left for Mo (7 pending).
- BUG (INT): `complete_job` deadlock with 2 concurrent loops on one hotel; job-loop "never claim the same job" fails ~80% (TASKS P3.3b). Import limit counts CSV header as a row (max 1999 data rows).
- Gotcha: never run two `next dev` from apps/web at once (shared .next); mock Playwright (3101) vs API server (3190) sequentially.
