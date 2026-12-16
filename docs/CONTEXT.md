# CONTEXT.md (every agent reads this first; max 150 lines)

Hotel video sourcing platform. Plug Media internal. **Never write the client's name** anywhere (code, data, commits, prompts, UI). Use `CLIENT` / "Client Portal".
Full plan: `docs/DEV_PLAN.md` (read only the sections your ticket names).

## Product in one paragraph
Mo imports hotels. AI pipeline finds each hotel's official Instagram account, lists its reels, scouts covers, picks up to 10 reels by category quota, downloads, trims with ffmpeg into silent 9:16 H.264 clips. Mo reviews clips in a QC dashboard (Approve / Needs editing / Reject + rating + remark). Needs editing -> re-trim; Reject -> next best reel. Approved clips export to a folder + CSV (local) or Drive + Sheet (google).

## Business rules (source: `data/rules.json`, typed copy in `packages/shared/src/rules.ts`)
Quota per hotel, priority order: Views & Vantage Points 3, Unique Hotel Features & Experiences 2, Rooms & Suites 2, Food & Beverage 1, Property Surroundings & Location 1, Hotel Amenities 1 (total 10).
Verdict: `go` if >= 5 usable reels, else `skip`; `not_found` if no official account.
Hard rejects (client reviewer guidelines, Dec 2026): dark/night; heavy filters or dull grey colour; on-screen text incl. offer/price text; logos, watermarks, creator handles, app buttons (plain hotel logo at the very end is OK); stacked/split frames or frame-in-frame; photos/stills/slideshows; talking to camera, narration, voiceover; landscape, cropped landscape or black bars; <720p, blurry, soft upscale, screen recorded; shaky handheld; time-lapse, fast-forward, 360; amateur look; product/person as subject; generic or not relevant; parties/events; flashy transitions or >5 cuts; wrong hotel. People enjoying the hotel are a plus (5 = a person enjoying the hotel). Reviewer rating 0-5, aim for 4+. Go if >= 1 usable reel (pay is per accepted clip).
Allowed: guests from behind/far, hands, staff out of focus, golden hour.
Output: 9:16, >= 720x1280, < 30 s, < 10 MB, silent, H.264, ffmpeg `-preset veryfast -crf 22 -maxrate 4000k -bufsize 8000k -pix_fmt yuv420p -movflags +faststart -r 30` (raise CRF 24/26/28 until < 10 MB). Name `{HotelID}_{Category}_{N}.mp4` (category slug, see rules.ts).
Trim: straight cuts only, max 2 cuts (keep segments) per clip.

## Stack (frozen)
TypeScript (strict, ESM), Node 24, pnpm workspace. Next.js 15 App Router + Tailwind + shadcn/ui. Supabase (local via Supabase CLI). Docker Compose (web + worker). Anthropic SDK. googleapis. zod. pino logging. Vitest; Playwright Test for UI only. IG runner calls `instaloader` and `yt-dlp` CLIs via `execFile` (argument arrays, never shell strings).

## Folder map
```
apps/web          Next.js dashboard (host port 3100; 3000 is used by another app)
apps/worker       cloud job runner: runtime agents, ffmpeg, exporter (Docker)
apps/ig-runner    native Mac process: list_reels, download_reel
packages/shared   @hsa/shared: schemas/, rules.ts, logger.ts, jobs/ (job loop), prompts/, google/, instagram/ (interface)
supabase          config.toml, migrations/, seed.sql
fixtures          ig/ (listings JSON, covers), reels/ (sample mp4, gitignored), llm/ (replay responses)
eval              labelled reels for Scout/Inspector eval
docs              CONTEXT, HANDOFF, TASKS, ADR-*, API.md, reviews/, logs/DEVLOG.md
```

## Data model (summary; exact SQL in supabase/migrations)
hotels, reels (raw_path), clips (qc_status pending|approved|needs_editing|rejected, version), jobs (type, runner local|cloud, status queued|running|done|failed, attempts, not_before), runners (heartbeat), events (audit + llm cost).
Buckets: `raw`, `clips`, `frames`.
Job types: find_account(cloud) -> list_reels(local) -> scout_reels(cloud) -> download_reel(local) -> inspect_and_cut(cloud); revise_clip(cloud); export_hotel(cloud).

## Run modes (env switches)
| Var | Values | Default local |
|---|---|---|
| `IG_SOURCE` | fixture, live | fixture |
| `LLM_MODE` | replay, live (+ `LLM_RECORD=1` saves responses) | replay |
| `EXPORT_TARGET` | local, google | local |
| `LOG_LEVEL` | debug, info, warn, error | debug |
| `LOG_PRETTY` | 1, 0 | 1 |

## Env var names
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL_SMALL` (claude-haiku-5-5), `ANTHROPIC_MODEL_VISION` (claude-sonnet-5-5), `GOOGLE_APPLICATION_CREDENTIALS`, `GOOGLE_SHARED_DRIVE_ID`, `GOOGLE_SHEET_ID`, `EXPORT_DIR` (./exports), `FIXTURES_DIR` (./fixtures), `IG_DAILY_BUDGET` (300), `IG_MIN_DELAY_MS` (3000), `IG_MAX_DELAY_MS` (6000), `WORKER_POLL_MS` (2000).
Local Supabase: API `http://127.0.0.1:55321` (from containers `http://host.docker.internal:55321`), Studio `:55323` (ports moved to 553xx: another local Supabase project uses 543xx). Keys: `supabase status -o env`.

## Logging standard (mandatory)
**App logs:** use `createLogger(service)` from `@hsa/shared/logger` (pino). JSON in prod, pretty when `LOG_PRETTY=1`. Never `console.log` in app code.
- Always bind context: `service`, and when known `jobId`, `jobType`, `hotelId`, `clipId`, `runner`.
- Levels: `debug` internals; `info` job start/finish, state changes; `warn` retries, throttling, circuit breaker; `error` failures with `err`.
- Durations: `durationMs` on every job finish, ffmpeg run, LLM call, IG request.
- LLM calls log `model`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `costUsd`, and also write an `events` row (kind `llm_call`) so cost per hotel is queryable.
- Redaction: logger redacts `*.cookie*`, `*.authorization`, `*.apiKey`, `*key*`, `*token*`(except token counts), `*password*`.
- Every job transition writes an `events` row (kind `job_started|job_done|job_failed|job_retry`).

**Dev log (agents):** append one line per ticket state change to `docs/logs/DEVLOG.md`:
`YYYY-MM-DD HH:MM | ROLE | TICKET | started|done|blocked | short note`
On finishing a ticket also append a 5 to 10 line entry to `docs/HANDOFF.md` (what built, paths, env vars, how to test, open issues).

## Working rules for agents
1. Read only CONTEXT.md + files your ticket lists. Grep before opening big files.
2. Stay inside your output paths. Do not edit another agent's area; note needs in HANDOFF "open issues".
3. **Do not add npm dependencies** outside the list in TASKS.md "Allowed deps" for your area. Need one? Report it.
4. Contracts (`packages/shared/src/schemas`, `supabase/migrations`, `docs/API.md`) are frozen after Phase 1. Change = ADR + ORC approval.
5. No git commits; ORC handles git.
6. Stop rule: 2 failed attempts at the same problem -> stop, log `blocked` in DEVLOG, report.
7. Tests use fixtures, never live Instagram or live Claude.

## Machine safety (user rule, mandatory)
Never affect the user's other Docker resources or servers: no prune/rmi/rm/`volume rm`/`compose down -v`, never stop other Supabase projects, no ssh/doctl/droplet changes. Compose project `hsa`, names prefixed `hsa-`. Ports: Supabase 553xx, web 3100. Port taken? Pick another, never stop the other process.
