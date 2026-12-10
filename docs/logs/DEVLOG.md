# DEVLOG (append-only, one line per ticket state change)

Format: `YYYY-MM-DD HH:MM | ROLE | TICKET | started|done|blocked | note`

2026-12-06 00:00 | ORC | P0.1 | done | ADR-001 written (own IG account, instaloader + yt-dlp, native runner)
2026-12-06 00:00 | ORC | P0.2 | done | CONTEXT.md v1 with logging standard
2026-12-06 00:00 | ORC | P0.3 | blocked | needs Mo: ANTHROPIC_API_KEY, Google service account + test Shared Drive (only for live runs; fixture/replay work without)
2026-12-06 15:45 | OPS | P1.4 | started | root configs, docker, make
2026-12-06 15:45 | QA | P1.5 | started | eval ground truth + label template
2026-12-06 15:45 | ARC | P1.1 | started | migrations + seed
2026-12-06 15:45 | ARC | P1.2 | started | shared schemas, rules, logger, interfaces
2026-12-06 15:45 | ARC | P1.3 | started | API.md + prompts
2026-12-06 15:46 | QA | P1.5 | done | 50 hotels GT, 40-row label template, README, vitest 4 pass
2026-12-06 15:55 | ARC | P1.1 | done | 3 migrations + seed; db reset + admin sign-in + job RPCs verified on a scratch copy (alt ports) because :54321-54324 are held by another local Supabase project (gtmhero)
2026-12-06 15:55 | ARC | P1.2 | done | schemas/rules/logger/interfaces/db-types; typecheck + 26 unit tests green
2026-12-06 15:55 | ARC | P1.3 | done | docs/API.md + 5 prompts
2026-12-06 16:05 | OPS | P1.4 | done | stack validated: supabase 553xx, web :3100, worker, ig-runner
2026-12-06 16:09 | REV | Gate1 | done | PASS WITH FIXES; 3 Must-fix open (signup, .gitignore, atomic QC RPC); see docs/reviews/phase-1.md
2026-12-06 16:11 | ORC | Gate1 | done | signup disabled, .gitignore restored, ADR-002 approved (atomic QC RPC, job hardening, handler contract); AIE split into AIE-A/AIE-B
2026-12-06 16:13 | QA | P2.8 | started | eval runner, QA.md, e2e skeleton
2026-12-06 16:20 | FE | P2.7 | started | pages, mocks, e2e
2026-12-06 16:13 | BE | P2.1 | started | qc_action migration, web API, supabase clients
2026-12-06 16:13 | BE | P2.2 | started | exporters, google, export_hotel handler
2026-12-06 16:13 | AIE-B | P2.5 | started | media utils (probe, grid, frames, trim, encode, spec)
2026-12-06 16:13 | AIE-B | P2.6 | started | runtime agents, llm client replay/record, quota, handlers
2026-12-06 16:14 | AIE-A | P2.3 | started | jobs/types.ts contract first, then loop + migration 000005
2026-12-06 16:14 | AIE-A | P2.4 | started | IG runner, fixture/live sources, throttle
2026-12-06 16:14 | QA | P2.8 | done | eval/run.ts + metrics, csv split, QA.md, e2e skeleton; vitest eval 8 pass
2026-12-06 16:19 | BE | P2.1 | done | migration 000004, supabase clients, middleware, 9 routes, tests green
2026-12-06 16:19 | BE | P2.2 | done | local+google exporters, getExporter, export_hotel handler
2026-12-06 16:26 | AIE-B | P2.5 | done | probe/coverGrid/sampleFrames (own bitmap labels, no drawtext)/trim/encode CRF ladder/checkSpec; SpecError on landscape; 7 tests
2026-12-06 16:26 | AIE-B | P2.6 | done | llm client replay/synthetic/live/record, 4 agents, quota, 4 handlers + main.ts; 28 tests; est. ~$0.11/go hotel
2026-12-06 16:27 | AIE-A | P2.3 | done | jobs/{types,loop,client}.ts, migration 000005 applied, db-types regenerated; unit + integration (tests/integration/job-loop.test.ts) green
2026-12-06 16:27 | AIE-A | P2.4 | done | ig-runner list_reels/download_reel, fixture/live sources, IgThrottle; 3 fixture hotels (62 reels); fixture run verified
2026-12-06 16:45 | FE | P2.7 | done | login, hotels, QC, review, jobs on MSW; 5 e2e pass; typecheck/lint/build ok
2026-12-06 16:29 | ORC | P2-merge | done | added shared exports (jobs, instagram, exporters); fixed logger nested-child binding loss (+test); middleware mock bypass (dev only) + /mock assets; stopped stale placeholder ig-runner (ours); 108 unit + 5 Playwright green
2026-12-06 16:33 | REV | Gate2 | done | PASS WITH FIXES: 2 must-fix closed (IG handle/code validation, export error wrapping), 11 should-fix open, see docs/reviews/phase-2.md
2026-12-06 16:34 | ORC | Gate2 | done | approved IgHandle/IgCode schema tightening (ADR-002 §8-10); Phase 3 started: INT + FE-INT
2026-12-06 16:35 | FE-INT | P3.2 | started | web real-mode integration
2026-12-06 16:35 | INT | P3.1 | started | migration 000006, e2e pipeline, demo
2026-12-06 17:00 | FE-INT | P3.2 | done | real mode verified; hotel_summary/costs, S5/S6/S7/S10, @real e2e
2026-12-06 17:09 | INT | P3.1 | done | migration 000006 (hotel decision after complete_job, no_usable_clips/exporting, views, grants, keep-attempt, claim scope, daily_budget); S1/S3/S11 fixed; test:pipeline 3/3, integration 25/25, unit 115; make pipeline-demo ok; worker image builds
2026-12-06 17:13 | ORC | P3-merge | done | clean supabase db reset from 6 migrations OK, db-types match; 115 unit + 25 integration + 3 pipeline + 5 playwright green; status badges for exporting/no_usable_clips; removed stray TASKS.md-E; started QA P3.3 + OPS P4.0/P4.2
2026-12-06 17:13 | QA | P3.3 | started | eval real agents, real UI e2e, import 413, report
2026-12-06 17:13 | OPS | P4.0+P4.2 | started | gate script, clean-clone, restart safety, runbook
2026-12-06 17:24 | OPS | P4.0 | done | scripts/ops/gate.sh + make gate; gate PASS (0 FAIL, 6 PENDING live/manual); job-loop deadlock flake found
2026-12-06 17:24 | OPS | P4.2 | done | clean clone green; kill -9 worker/ig-runner mid-job requeued ~122 s, no dupes; RUNBOOK + backup
2026-12-06 17:25 | QA | P3.3 | done | suites: unit 115, integ 31 (job-loop deadlock flaky/fails, bug P3.3b), pipeline 3, pw mock 5, pw real 2; report docs/reports/phase-3-qa.md
2026-12-06 17:26 | ORC | P3.3b | done | deadlock root cause: events FK KEY SHARE vs hotels FOR UPDATE; fixed with per-hotel advisory lock (migration 000007) + regression test (12x5 concurrent completes); job-loop suite 6/6 green; import CSV trailing-newline off-by-one fixed
2026-12-06 17:55 | REV | Gate3 | done | PASS WITH FIXES (0 Must-fix, 9 Should-fix); gate 0 FAIL / 6 PENDING; docs/reviews/phase-3.md
2026-12-06 17:41 | ORC | Gate3 | done | REV PASS WITH FIXES; ORC applied SF1 (failed slot job -> slot_unfilled + hotel decision) + SF3 (skip locked) in migration 000008 with tests; SF5/SF6 Makefile safe-reset (confirm+backup) + safe ig-runner stop; RUNBOOK updated; make gate FAIL 0 PENDING 6
2026-12-06 22:24 | ORC | WEB-W0 | started | contracts: ig-bridge protocol, media-web api, DB contract in docs/web/TASKS_WEB.md; wave 1 agents ARC, EXT, MEDIA, WEB-FE, WEB-AIE
2026-12-06 22:25 | MEDIA | W0.2/W3.1/W3.2 | started | media-web engine on mediabunny + WebCodecs
2026-12-06 22:25 | AIE | W4.2 | started | browser pipeline: agents, handlers, job loop, mock bridge, tests
2026-12-06 22:26 | EXT | W2.1-W2.3 | started | MV3 extension: bridge, IG controller, offscreen media/files, settings, parsers+tests
2026-12-06 22:26 | FE | W4.1 | started | webapp UI: vite/tailwind/hashrouter, auth, screens, status bar
2026-12-06 22:27 | ARC | W1.2 | started | web DB: profiles/workers/app_secrets/app_meta, owner RLS, web_* RPCs, seed, RLS tests
2026-12-07 11:27 | MEDIA | W0.2/W3.1/W3.2 | done | @hsa/media-web on mediabunny: 18/18 Playwright (real Chrome) green, typecheck green; encode ~1.1-2 s per 10 s clip; LOCAL_CHECKS added to rules.ts
2026-12-07 11:28 | EXT | W2.1-W2.3 | done | MV3 ext id fohmobnmgijkpiplkbppnbhgdpdncook; all 13 kinds; offscreen media-web + folder; IG tab paced 3-6 s; 25 unit tests; Chromium smoke hello OK
2026-12-07 11:29 | FE | W4.1 | done | 7 screens + status bar/banners; typecheck+build green; dev 3200 OK; Playwright smoke (chrome, mock bridge) login->import->detail->review/jobs/settings OK
2026-12-07 11:30 | AIE | W4.2 | done | src/pipeline (agents, 7 handlers, job loop, Web Locks, breaker/budget, replay), bridge-mock; 44 webapp tests green; open: web_replace_clip_reel not granted to authenticated
2026-12-07 11:35 | ARC | W1.2 | done | migrations 20261207000001-4, web_* RPCs, seed_web + web-seed.ts, db-types regen, web-rls 18/18; MVP job-loop.test fails when an owned hotel is first in hotels (see HANDOFF)
2026-12-07 11:36 | ORC | WAVE1 | done | ARC/EXT/MEDIA/FE/AIE merged; typecheck, 184 unit, lint, builds green; wave 2 QA/OPS/REV started
2026-12-07 11:37 | QA | W4.3/W6.1 | started | webapp Playwright e2e (mock bridge, replay LLM, local Supabase), pipeline vs real DB, job-loop test fix, extension smoke, QA checklist
2026-12-07 11:42 | OPS | W5.2 | started | CI/CD workflows (ci, pages-deploy, extension-release, db-migrate), DEPLOY.md, RUNBOOK_WEB.md
2026-12-07 11:42 | OPS | W5.2 | done | 4 workflows + scripts/ops/web-lint-workflows.sh (YAML via ruby + bash -n: ok; actionlint not installed) + web-backup.sh; DEPLOY.md, RUNBOOK_WEB.md, README section; workflows not run on GitHub yet
2026-12-07 11:42 | REV | W1-REVIEW | done | docs/web/reviews/wave1-review.md: 1 critical (hsa.trusted bypass via chained pg_graphql mutations), 1 high (dedupe-key squatting), 5 medium, 12 low; typecheck+lint green
2026-12-07 11:49 | QA | W4.3/W6.1 | done | webapp e2e 11/11 (chain mock+replay on real DB, sourcer2 RO, admin reassign, auth, ext smoke); job-loop + api-routes fixed; QA_CHECKLIST.md; no app bugs found
2026-12-07 11:45 | ARC | SEC-FIX | started | DB findings of wave1-review (C1 trust bypass, H1 dedupe squatting, M1, L1-L6)
2026-12-07 12:05 | ARC | SEC-FIX | done | migration 20261207000010_web_security_fixes.sql (trust flag removed, internal _cores, pg_graphql dropped, dedupe per (hotel_id,key), storage/app_secrets/workers/events tightened); web-security.test.ts 14/14 + web-rls 18/18; integration 55/66 (11 = api-* need MVP Next on :3190, not running); typecheck green
2026-12-10 15:40 | ORC | SEC-FIX app+EXT | done | M2-M5, L7-L12 verified; test fixes + ext sec tests; unit 196, integration 66/66, e2e 11/11, lint/typecheck green
2026-12-10 15:58 | ARC+QA | L9-DB/W6.2/PILOT | started | poster_b64 base64 check constraint, scripts/ops/cost-report.ts, docs/web/PILOT.md
2026-12-10 16:02 | ARC+QA | L9-DB/W6.2/PILOT | done | migration 20261210000002 poster_b64 base64 check (+test), scripts/ops/cost-report.ts (+unit test), docs/web/PILOT.md, RUNBOOK/QA_CHECKLIST stale fixes; typecheck/lint green, web-* 33/33, unit 204/206 (2 handlers fails from concurrent pipeline edits)
2026-12-10 16:10 | FE | W7 onboarding/split | done | set-password + auth-link handling before HashRouter, forgot password, Team invite guide/inactive users, CSV drag-drop, lazy routes + lazy pipeline (entry 1128->227 kB); auth e2e 6/6 on :3210, unit 214, lint/typecheck/build green
2026-12-10 16:10 | AIE+ARC | REASSIGN-FILES | done | migration 20261210000001 (reassign clears clips.local_name) + pipeline re-creates missing clip files (same cuts) / inline raw download; QC 'preparing'; unit 214, integration web-* 33/33, e2e 15/15
2026-12-10 16:10 | ORC | WAVE3 | done | FE onboarding, reassign re-materialize, L9 + cost report + PILOT.md merged; unit 214, integration 67, e2e 15, media-web 18; ffprobe from PATH for Linux CI
