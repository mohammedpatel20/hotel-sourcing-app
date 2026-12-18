# TASKS.md (task board, owned by ORC)

Status: `todo` | `doing` | `done` | `blocked`. Agents update only their own rows' status (and DEVLOG/HANDOFF).

## Repo conventions (set by ORC in Phase 0)
- pnpm workspace; packages consume `@hsa/shared` as TS source (no build step). Exports: `@hsa/shared` (index), `@hsa/shared/<file>` (e.g. `@hsa/shared/logger`, `@hsa/shared/rules`), `@hsa/shared/schemas`.
- Worker and IG runner run with `tsx` (also inside Docker). Web uses `transpilePackages: ["@hsa/shared"]`.
- Tests: Vitest at root (`vitest.config.ts` with projects `unit` and `integration`). Unit tests next to code in `test/` folders. Integration tests in `tests/integration/` need the local stack.
- All dependencies are already installed. **Allowed deps** (already in package.json; do not add others):
  - shared: zod, pino, pino-pretty, @supabase/supabase-js, @anthropic-ai/sdk, googleapis, papaparse
  - worker / ig-runner: @hsa/shared, @supabase/supabase-js, zod, pino (+ worker: @anthropic-ai/sdk, googleapis)
  - web: next 15, react 19, @supabase/ssr, @supabase/supabase-js, zod, papaparse, tailwindcss v4 (@tailwindcss/postcss), clsx, tailwind-merge, class-variance-authority, lucide-react, @radix-ui/react-{slot,dialog,dropdown-menu,tabs,select,tooltip}, sonner, msw, @playwright/test
  - root dev: typescript, vitest, tsx, eslint, typescript-eslint, @eslint/js, @types/node
  - System CLIs: ffmpeg/ffprobe (worker; installed in Docker image), instaloader + yt-dlp (Mac only).

## Phase 1: Foundations
| ID | Owner | Status | Output | Acceptance |
|---|---|---|---|---|
| P1.1 | ARC | done | `supabase/migrations/*`, `supabase/seed.sql` | `supabase db reset` OK; RLS on all tables; buckets raw/clips/frames; seed: admin user `admin@local.test` / `admin12345`, 10 hotels from `data/hotels_batch1.csv` |
| P1.2 | ARC | done | `packages/shared/src/{schemas/,rules.ts,logger.ts,instagram/,exporter.ts,db-types.ts,index.ts}` | zod for all tables, job payloads (per type), runtime agent outputs; `rules.ts` mirrors `data/rules.json` + category slugs; `InstagramSource` + `Exporter` interfaces; logger per CONTEXT logging standard; typecheck passes; unit tests round-trip fixtures |
| P1.3 | ARC | done | `docs/API.md`, `packages/shared/src/prompts/{rules,finder,scout,inspector,reviser}.md` | every FE route defined with zod schema names; prompts output JSON matching schemas |
| P1.4 | OPS | done | root configs, `supabase/config.toml`, Dockerfiles, `docker-compose.yml`, `.env.example`, `Makefile`, `vitest.config.ts`, `eslint.config.js`, `apps/ig-runner/launchd/*.plist`, `docs/SETUP.md` | clean `make up` brings up Supabase + web + worker containers (placeholder mains OK); `make verify` runs typecheck + lint + tests |
| P1.5 | QA | done | `eval/` | hotel-level ground truth from `data/ig_check_batch1.csv`; reel-level label schema + template (40 rows) for Mo to fill; README |
| Gate | REV + ORC | done | `docs/reviews/phase-1.md` | PASS WITH FIXES; must-fix 1-2 fixed by ORC, 3 -> ADR-002 |

## Phase 2: Build (parallel; contracts only)
| ID | Owner | Status | Output |
|---|---|---|---|
| P2.1 | BE | done | `apps/web/lib/{db,supabase}/*`, `apps/web/middleware.ts`, `apps/web/app/api/**` route handlers, migration 000004 apply_qc_action (ADR-002 §1) |
| P2.2 | BE | done | `packages/shared/src/google/*` + local exporter `packages/shared/src/exporters/*`; `apps/worker/src/handlers/export_hotel.ts` |
| P2.3 | AIE-A | done | `packages/shared/src/jobs/*` (job loop, claim, retry, heartbeat, events) + migration 000005 (ADR-002 §4) |
| P2.4 | AIE-A | done | `apps/ig-runner/**` + `packages/shared/src/instagram/{fixture,live}.ts`, throttle, budget, circuit breaker |
| P2.5 | AIE-B | done | `apps/worker/src/media/*` (grid, frames, trim, encode, spec check) |
| P2.6 | AIE-B | done | `apps/worker/src/agents/*` (Finder, Scout, Inspector, Reviser, LLM client with replay/record), `apps/worker/src/quota.ts`, `apps/worker/src/handlers/*` (except export_hotel), synthetic fixtures |
| P2.7 | FE | done | `apps/web/app/**` pages + `components/**` on MSW mocks (no API route files) |
| P2.8 | QA | done | `eval/run.ts` eval script, unit test gaps |
| Gate | REV | done | `docs/reviews/phase-2.md` PASS WITH FIXES |

## Phase 3: Integration (local stack)
| ID | Owner | Status | Output |
|---|---|---|---|
| P3.1 | INT (AIE+BE) | done | full job chain incl. rework + export, offline modes (migration 000006, `pnpm test:pipeline`, `make pipeline-demo`) |
| P3.2 | FE-INT | done | mocks -> local API + realtime |
| P3.3 | QA | done | integration + E2E tests, eval report |
| Gate | REV + ORC | todo | full chain offline green; live 3-hotel run pending Mo's keys |

## Phase 4: Local Gate (needs Mo)
| ID | Owner | Status | Output |
|---|---|---|---|
| P4.0 | OPS | done | `make gate` script |
| P4.1 | QA | blocked | pilot 10 hotels live (needs API keys + Mo) |
| P4.2 | OPS | done | clean-clone + restart test |

## Phase 3 carry-overs (from Phase 2 reports)
- P3.1a: export never triggers when the last slot goes unfilled inside inspect_and_cut/revise_clip (check_hotel_complete sees the caller's own running job). Fix: complete_job re-runs check_hotel_complete for pipeline job types after marking done (or exclude caller job). **done (INT: complete_job re-runs check_hotel_complete)**
- P3.1b: fixture IG source must handle unknown handles (synthetic Finder invents handles offline) -> fall back to a default fixture listing. **done (INT: fixtures/ig/default-listing.json)**
- P3.1c: add `clip_created`, `hotel_status` to EventKind enum. **done (INT: S3 kinds added)**
- P3.1d: switch imports to `@hsa/shared/jobs` (export added by ORC). **done (INT)**
- P3.3a: eval/run.ts uses real agents from apps/worker/src/agents. **done (QA)**
- P3.3b: complete_job deadlock under 2 concurrent loops on one hotel (job-loop integration test fails ~80%); see docs/reports/phase-3-qa.md. **done (ORC)** -: migration 20261206000007_hotel_lock_fix.sql (advisory lock, no FOR UPDATE on hotels) + tests/integration/hotel-lock.test.ts
- P3.x: replay keys include JPEG bytes (ffmpeg build differences Mac vs Docker) -> consider hashing frame timestamps + source hash instead.
- P3.1e: docs/API.md RPC table -> new complete_job/fail_job(p_worker) signatures; JobRow zod add heartbeat_at (ADR-002 §4 amendment). **done (INT: + views section)**
- P3.1f: circuit-breaker requeue must not consume an attempt (pause_runner_jobs should decrement/keep attempts). **done (INT: fail_job p_keep_attempt)**
- P3.2a: GET /api/costs (per-hotel sum of llm_call events) + runners daily budget field; hotels verdict filter server-side. **(INT: views hotel_summary/hotel_costs + runners.daily_budget done; route/filter = FE-INT)**
- P3.2b: next.config.mjs webpack alias msw/browser=false for server (FE added); keep.
