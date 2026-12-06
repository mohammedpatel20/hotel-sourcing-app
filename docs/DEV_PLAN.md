# Hotel Video Sourcing Platform: Development Plan

Plug Media internal. Confidential: never put the client's name in code, repos, prompts or UI. Use `CLIENT` / "Client Portal" everywhere.

Version 1.1 | Owner: Mohammed Patel | Status: Ready to execute

**v1.1 changes:** local-first development (whole app runs on one Mac via Docker + local Supabase; nothing goes to cloud until the Local Gate passes, see 3.4). Instagram strategy decided (own account, browser cookies, yt-dlp + instaloader on the Mac, no Playwright scraping, see section 2).

---

## 0. How to use this document

1. The **Orchestrator** (a human or the lead AI session) runs the phases in order and starts agents only when their inputs exist.
2. Every agent reads **only** `CONTEXT.md` plus the files listed under its "Inputs". Nothing else is pasted into its prompt.
3. Every agent finishes by writing its deliverables to the repo and a 5 to 10 line entry in `HANDOFF.md`. The next agent reads that entry, not the previous agent's conversation.
4. A task is done only when its "Validation" checks pass.
5. **Local first.** Every ticket is built and validated against the local stack (section 3.4). Nothing is deployed to any cloud service until the Local Gate (Phase 4) passes.

---

## 1. Product summary

**Goal:** replace human interns with AI agents that source hotel videos from official Instagram accounts, and give Mo a quality-check (QC) dashboard to approve, reject or send clips back for rework.

### 1.1 What the product does (MVP)

| # | Capability | Who uses it |
|---|---|---|
| 1 | Import hotels (CSV or paste from the Client Portal list) | Mo |
| 2 | Find and verify each hotel's official Instagram account | Sourcing agents |
| 3 | Scan reels and score category coverage; mark hotel Go / Skip / Not found | Sourcing agents |
| 4 | Pick up to 10 clips per hotel by category quota | Sourcing agents |
| 5 | Download, trim (fades, text, logos, faces), export silent H.264 MP4 | Clip worker |
| 6 | QC dashboard: watch clip, Approve / Needs editing / Reject, rating 1 to 5, remark | Mo |
| 7 | Rework loop: remark goes back to an agent, which re-trims or replaces the clip | Sourcing agents |
| 8 | Export approved clips: Drive folder + Google Sheet row (IG link, Drive link) | System |

### 1.2 Business rules (single source of truth, copy into `CONTEXT.md`)

**Category quota per hotel (10 videos, fill in this priority order):**

| Priority | Category | Quota |
|---|---|---|
| 1 | Views & Vantage Points | 3 |
| 2 | Unique Hotel Features & Experiences | 2 |
| 3 | Rooms & Suites | 2 |
| 4 | Food & Beverage | 1 |
| 5 | Property Surroundings & Location | 1 |
| 6 | Hotel Amenities | 1 |

**Hotel verdict:** Go if at least 5 usable clips exist (Mo's rule), otherwise Skip. Not found if no official account.

**Hard rejects (any one = reject or trim it out):** dark or night footage; heavy colour grading; on-screen text; logo intro/outro or end card; stacked or split frames; single static shot or photo slideshow; faces to camera or talking heads; swimwear; landscape or black bars; below 720p, blurry, screen recorded; brand ads or collabs; generic clip that could be any hotel; parties and events; fades or transitions; wrong hotel (chain account posting another property).

**Allowed:** guests from behind or far away, hands and arms, staff out of focus, golden hour.

**Output file spec:** vertical 9:16, at least 720x1280, under 30 s, under 10 MB, silent, H.264, `-preset veryfast -crf 22 -maxrate 4000k -bufsize 8000k -pix_fmt yuv420p -movflags +faststart -r 30`. Name: `{HotelID}_{Category}_{N}.mp4`.

**Trim policy:** straight cuts only. Max 2 cuts per clip, otherwise discard the reel.

---

## 2. Instagram access (decided, record as ADR-001)

**Decision:** use Mo's own Instagram account through the session already logged in on Mo's Chrome. No bot account, no paid provider, no Playwright scraping.

| Concern | Decision |
|---|---|
| Where it runs | **IG runner** process on Mac, natively (not in Docker: it must read Chrome's cookies). Same in local dev and in production. |
| Login | `--cookies-from-browser chrome`. No password or cookie file in the repo or env. |
| List reels | `instaloader` CLI (reel code, caption, cover, duration). |
| Download | `yt-dlp` CLI, best mp4. |
| Pace | 3 to 6 s between requests with jitter; daily request budget (start at 300). |
| Circuit breaker | Any challenge, login prompt or 429: pause all IG jobs for 3 hours, mark runner `paused` on the Jobs page. |
| Swappable | Behind the `InstagramSource` interface. Fallback if the account is restricted: Graph API Business Discovery (backlog). |

Accepted risk: the account may get temporary "try again later" blocks; the circuit breaker stops before it escalates.

---

## 3. Architecture

```
                +--------------------+
  Mo (browser)  |  QC Dashboard      |  local: Docker (localhost:3000)
  ------------> |  /hotels /qc /jobs |  cloud: Vercel
                +---------+----------+
                          | Supabase JS (auth + realtime)
                +---------v----------+
                |  Supabase          |  local: `supabase start` (Docker)
                |  Postgres + Auth   |  cloud: Supabase project
                |  Storage + Realtime|
                +----+----------+----+
     claims runner=local |    | claims runner=cloud
          +--------------v-+ +v-------------------+     +------------------+
          | IG runner      | | Worker service     |---->|  Claude API      |
          | Mac, native    | | Node 20 + ffmpeg   |     +------------------+
          | instaloader    | | local: Docker      |---->  Exporter
          | yt-dlp         | | cloud: Railway     |       (local folder | Google Drive + Sheets)
          | Chrome cookies | +--------------------+
          +----------------+
```

Only the values in `.env` change between local and cloud. The code, images and migrations are identical.

**Stack (fixed, do not re-debate):** TypeScript everywhere, pnpm monorepo, Next.js 15 App Router + Tailwind + shadcn/ui, Supabase (Postgres, Auth, Storage, Realtime) via Supabase CLI locally, Docker Compose for local web + worker, Node worker with ffmpeg in Docker, IG runner (Node) calling `yt-dlp` and `instaloader` CLIs (the only Python dependency, used as a CLI), Anthropic SDK, Google APIs (service account), Vitest + Playwright Test (UI tests only).

**Repo layout:**

```
/apps/web            Next.js dashboard (+ Dockerfile)
/apps/worker         cloud job runner: runtime agents, ffmpeg, exporter (+ Dockerfile)
/apps/ig-runner      native Mac process: list reels, download reels
/packages/shared     types, zod schemas, rules.ts (quotas, rejects), prompts/, google/
/supabase            config.toml, migrations (incl. storage buckets), seed.sql
/fixtures            IG listings (JSON), sample reels (gitignored mp4s), LLM replay responses
/docs                CONTEXT.md, HANDOFF.md, ADR-*.md
docker-compose.yml   web + worker for local
.env.example         every env var, with local defaults
Makefile             up / down / reset / verify / gate
```

### 3.1 Runtime AI agents (inside the product)

These are the "AI interns". They are pipeline steps, not chatty agents. Each is one Claude call (or a short tool loop) with a strict JSON output validated by zod.

| Runtime agent | Input | Output (JSON) | Model tier |
|---|---|---|---|
| **Finder** | hotel name, city, portal IG hints | `{handle, accountType: hotel|chain|none, confidence, evidence}` | small/fast |
| **Scout** | 12 to 60 reel cover thumbnails + captions (sent as one image grid) | `{reels:[{code, category|null, rejectReasons[]}], coverage, verdict}` | vision, mid |
| **Clip Inspector** | 4 to 6 frames sampled across one reel + duration | `{keep:boolean, category, cuts:[{start,end}], issues[]}` | vision, mid |
| **Reviser** | Mo's remark + previous inspector output + frames | new `cuts` or `replace:true` | vision, mid |

Deterministic code (no LLM) handles: downloads, ffmpeg trims, file naming, quota allocation, Drive/Sheets upload, retries.

**Token rules for runtime agents:**

- Send images as one contact-sheet grid per call (ffmpeg tile), never one image per message.
- Thumbnails at 256 px wide; frames at 384 px.
- Rules live in a cached system prompt (`packages/shared/prompts/rules.md`) using prompt caching.
- No free text in outputs; JSON only, max_tokens tight (300 to 800).
- Scout runs before any download, so Skip hotels never cost download or frame tokens.

### 3.2 Data model (Supabase)

```
hotels(id, portal_id, name, city, country, ig_handle, ig_account_type,
       coverage numeric, verdict text, status text, notes, created_at)
reels(id, hotel_id, ig_code, ig_url, cover_url, caption, duration_s,
      scout_category, scout_rejects text[], picked boolean,
      raw_path)                            -- original mp4 in Storage bucket `raw`
clips(id, hotel_id, reel_ids text[], category, slot int, cuts jsonb,
      storage_path, drive_url, duration_s, size_bytes,
      qc_status text default 'pending',   -- pending|approved|needs_editing|rejected
      rating int, remark text, version int default 1, created_at)
jobs(id, type text, runner text,          -- local (IG runner) | cloud (worker)
     payload jsonb, status text, attempts int, not_before timestamptz,
     error text, created_at, started_at, finished_at)
runners(id, kind, status, last_seen, requests_today)   -- heartbeat, shown on Jobs page
events(id, entity, entity_id, kind, data jsonb, created_at)   -- audit log
```

Storage buckets (created in a migration so local and cloud match): `raw` (downloaded reels), `clips` (final MP4s), `frames` (grids and sampled frames).

Job types: `find_account` (cloud), `list_reels` (local), `scout_reels` (cloud), `download_reel` (local), `inspect_and_cut` (cloud), `revise_clip` (cloud), `export_hotel` (cloud).

### 3.3 Core flows

1. **Import** -> rows in `hotels` -> enqueue `find_account`.
2. `find_account` -> sets handle/type -> if hotel/chain enqueue `list_reels`, else verdict `not_found`.
3. `list_reels` (IG runner) -> stores `reels` rows + covers in `frames` -> enqueue `scout_reels`.
4. `scout_reels` -> computes coverage; usable >= 5 -> `go`, picks candidates per quota -> enqueue one `download_reel` per pick.
5. `download_reel` (IG runner) -> mp4 to `raw` bucket -> enqueue `inspect_and_cut`.
6. `inspect_and_cut` -> frames -> Clip Inspector -> ffmpeg -> `clips` bucket -> `clips` row (`pending`).
7. **QC** (Mo): approve / needs editing (remark) / reject (remark).
   - needs editing -> `revise_clip` (same raw reel, new cuts, version+1; no new download).
   - reject -> next best reel of same category -> `download_reel` -> `inspect_and_cut`.
8. Hotel has all slots approved (or no more candidates) -> `export_hotel` -> Exporter (local folder + CSV, or Drive + Sheet).

### 3.4 Local-first environment

The whole app runs on Mac before anything touches the cloud.

**Run modes (env switches; every external dependency has a local stand-in):**

| Dependency | Env var | Local / test value | Real value |
|---|---|---|---|
| Supabase | `SUPABASE_URL`, keys | `supabase start` (keys from `supabase status -o env`) | cloud project |
| Instagram | `IG_SOURCE` | `fixture` (reads `/fixtures`, no network) | `live` (Chrome cookies) |
| Claude | `LLM_MODE` | `replay` (saved responses, zero tokens) | `live` (also records new responses to `/fixtures` when `LLM_RECORD=1`) |
| Export | `EXPORT_TARGET` | `local` (`./exports/{HotelID}/` + `submission.csv`) | `google` (Drive + Sheets; can be tested locally against a test Shared Drive) |
| Auth email | (none) | Supabase's local mail inbox (see `supabase status`); seed creates an admin user | real email |

**One-command workflow (Makefile):**

```
make up       supabase start + supabase db reset (migrations + seed) + docker compose up web worker
              + start IG runner natively (pnpm --filter ig-runner dev)
make down     stop everything (data kept)
make reset    supabase db reset: wipe and reseed (seed.sql imports data/hotels_batch1.csv sample)
make verify   typecheck + lint + unit + integration tests against the local stack
make gate     Local Gate checks (Phase 4)
```

Local URLs: dashboard `localhost:3100`, Supabase API `localhost:55321`, Supabase Studio `localhost:55323` (553xx to avoid clashing with other local Supabase projects).

**Local stack rules:**

- Web and worker containers reach local Supabase via `host.docker.internal:55321`.
- The IG runner always runs natively on the Mac (needs Chrome cookies and the home IP), in both local and production.
- Schema changes only via migration files (`supabase migration new`); never edit tables in Studio. This is what makes the cloud push a replay of the same files.
- Fixture mode is the default for development; `live` is switched on only for end-to-end runs on real hotels.

**Promotion to cloud (Phase 5) is configuration only:** `supabase link` + `supabase db push`, deploy the same web and worker images, set env values, point the IG runner's `.env` at the cloud Supabase URL.

---

## 4. Development agents (the build team)

Seven roles. The Orchestrator is the only one that talks to all others.

| ID | Role | Runs in | Model tier |
|---|---|---|---|
| ORC | Orchestrator / PM | lead session | top |
| ARC | Architect | Phase 1 only (+ ADR on request) | top |
| BE | Backend engineer (DB, API, auth, Google APIs) | Phases 2 to 3 | mid |
| AIE | AI pipeline engineer (worker, runtime agents, ffmpeg, IG source) | Phases 2 to 3 | top |
| FE | Frontend engineer (dashboard) | Phases 2 to 3 | mid |
| QA | QA engineer (tests, eval set) | Phases 2 to 4 | mid |
| REV | Code reviewer + security | end of each phase | mid |
| OPS | DevOps (local stack, CI/CD, deploy) | Phases 1, 4 and 5 | small |

### 4.1 ORC: Orchestrator

- **Responsibilities:** owns `CONTEXT.md`, `HANDOFF.md`, task board; starts agents; resolves blockers; enforces token rules; final sign-off per phase.
- **Tasks:** create repo skeleton docs; split phases into tickets; dispatch parallel agents; merge order; run phase gates.
- **Deliverables:** `docs/CONTEXT.md` (max 150 lines), `docs/TASKS.md`, phase gate notes in `HANDOFF.md`.
- **Inputs:** this plan.
- **Validation:** every ticket has owner, inputs, output path, acceptance check; no agent started without its inputs.

### 4.2 ARC: Architect

- **Responsibilities:** freeze contracts so others can work in parallel without talking.
- **Tasks:**
  1. ADR-001 Instagram strategy (from section 2).
  2. Supabase migration SQL for section 3.2 + RLS (single admin role for MVP) + storage buckets; `seed.sql` with an admin user and sample hotels.
  3. `packages/shared`: zod schemas for all tables, job payloads, runtime agent outputs; `rules.ts` (quotas, verdict threshold, file spec); `InstagramSource` interface.
  4. API contract `docs/API.md`: route handlers used by FE (list hotels, list clips by hotel, QC action, import, job status).
  5. Prompt files `packages/shared/prompts/{finder,scout,inspector,reviser,rules}.md` with JSON schemas.
- **Deliverables:** the files above, compiling with `pnpm -w typecheck`.
- **Inputs:** `CONTEXT.md`, this plan sections 1 to 3.
- **Handoff:** to BE, AIE, FE in parallel. Contracts are frozen after Phase 1; changes need an ADR approved by ORC.
- **Validation:** `supabase db reset` applies migrations + seed on the local stack with no errors; zod schemas round-trip sample fixtures; REV approves.

### 4.3 BE: Backend engineer

- **Responsibilities:** data layer, API routes, auth, Google integrations, job enqueue.
- **Tasks:**
  1. Supabase client + typed queries in `apps/web/lib/db`.
  2. API route handlers per `docs/API.md` (import CSV, QC action, list endpoints).
  3. QC action logic: status change, enqueue `revise_clip` or replacement, version bump, `events` log.
  4. `Exporter` interface with two adapters: `local` (folder + CSV) and `google` in `packages/shared/google` (service account, files in a **Shared Drive** since service accounts have no Drive quota of their own): create hotel folder, upload, set anyone-with-link view, append/update sheet row.
  5. `export_hotel` job handler (lives in worker, uses the Exporter selected by `EXPORT_TARGET`).
- **Inputs:** `CONTEXT.md`, `packages/shared/`*, `docs/API.md`.
- **Outputs:** code + unit tests, `HANDOFF.md` entry listing endpoints and env vars.
- **Depends on:** ARC. **Parallel with:** AIE, FE.
- **Validation:** Vitest passes against local Supabase; QC action is idempotent (double click does not double enqueue); local export produces the folder + CSV; Google adapter tested once from local against a test Shared Drive (file viewable by link).

### 4.4 AIE: AI pipeline engineer

- **Responsibilities:** worker service, IG runner and all runtime agents.
- **Tasks:**
  1. Shared job loop (used by worker and IG runner): claim job filtered by `runner` (`FOR UPDATE SKIP LOCKED`, respects `not_before`), run handler, retry with backoff (max 3), write `events`, heartbeat to `runners`.
  2. `apps/ig-runner` + `InstagramSource` per section 2: `fixture` and `live` implementations of `listReels(handle, limit)` and `download(code)` (instaloader / yt-dlp via `execFile` with argument arrays, `--cookies-from-browser chrome`). Throttle 3 to 6 s with jitter, daily budget, circuit breaker. Runs as a launchd service (auto start, restart on crash).
  3. Media utils: cover grid builder, frame sampler (`ffmpeg -ss` at 10/30/50/70/90%), trimmer/concat with file spec, size check and re-encode loop.
  4. Runtime agents (Finder, Scout, Clip Inspector, Reviser) with cached rules prompt, JSON outputs validated by zod, one retry on schema failure; `LLM_MODE=replay|live` with recording.
  5. Quota allocator (pure function): picks reels per category by priority and score.
- **Inputs:** `CONTEXT.md`, `packages/shared/`*, ADR-001, prompt files.
- **Outputs:** `apps/worker` + Dockerfile, `apps/ig-runner`, fixtures recorded from 3 real hotels, `HANDOFF.md` entry with token cost per hotel measured on 3 hotels.
- **Depends on:** ARC. **Parallel with:** BE, FE.
- **Validation:** full pipeline runs offline in fixture + replay mode; end-to-end on 3 real hotels (live mode, local stack) produces clips meeting the file spec; average cost per hotel logged; circuit breaker trips on a simulated 429; no clip contains a hard-reject issue in the QA eval set at a rate above 20%.

### 4.5 FE: Frontend engineer

- **Responsibilities:** QC dashboard.
- **Screens:**
  1. **Hotels** table: ID, name, IG handle (link), verdict badge, coverage %, clips approved x/10, status; filters; Import button.
  2. **Hotel QC** page: 6 category columns, clip cards with inline vertical player, IG link, version, Approve / Needs editing / Reject, rating 1 to 5, remark box; keyboard shortcuts (A, E, R, 1 to 5, J/K next/prev).
  3. **Review queue**: all `pending` clips across hotels, one at a time, fastest path for Mo.
  4. **Jobs** page: running/failed jobs with error and retry button; IG runner status (online / paused / offline from `runners.last_seen`) and requests used today.
- **Inputs:** `CONTEXT.md`, `docs/API.md`, `packages/shared/schemas`. Build against MSW mocks generated from schemas until BE is ready, then against local Supabase.
- **Outputs:** `apps/web` pages + components, Playwright smoke tests, `HANDOFF.md` entry.
- **Depends on:** ARC. **Parallel with:** BE, AIE.
- **Validation:** realtime update when a job finishes; QC action under 300 ms perceived; works at 1366x768 and on mobile width for quick reviews.

### 4.6 QA: QA engineer

- **Responsibilities:** tests and the quality eval set.
- **Tasks:**
  1. Build `eval/` set: 40 labelled reels from the trial batch (20 approved, 20 with known rejects: text, logo, stacked, dark, faces, swimwear, static). Store codes + labels only, not videos.
  2. Eval script: runs Scout + Clip Inspector on the set, outputs precision/recall per reject type.
  3. Integration tests against the local stack: import -> find -> list -> scout -> download -> inspect -> QC -> revise -> export, with `IG_SOURCE=fixture`, `LLM_MODE=replay`, `EXPORT_TARGET=local`.
  4. Playwright E2E for QC screen.
- **Inputs:** `CONTEXT.md`, `packages/shared`, `HANDOFF.md` entries from BE/AIE/FE.
- **Depends on:** Phase 2 deliverables (starts eval set in Phase 1 in parallel).
- **Validation:** eval reject recall at least 85% on text/logo/stacked/faces; `make verify` green.

### 4.7 REV: Code reviewer

- **Responsibilities:** one review pass per phase on the diff only.
- **Checklist:** contract adherence (zod/API), no client name anywhere, secrets only in env, no IG cookies or session files in the repo or logs, schema changes only via migrations, RLS on, job idempotency, ffmpeg command injection safe (no shell string building), prompt outputs validated, token rules followed (image grids, caching, max_tokens).
- **Inputs:** the phase diff + `CONTEXT.md`. Never the whole repo.
- **Output:** `docs/reviews/phase-N.md` with Must-fix / Should-fix lists (max 20 items).
- **Validation:** all Must-fix closed before ORC passes the gate.

### 4.8 OPS: DevOps

- **Tasks:**
  - Phase 1 (local stack): pnpm workspace, Supabase CLI project (`supabase init`), `docker-compose.yml` (web + worker), Dockerfiles, `.env.example`, `Makefile` targets from 3.4, IG runner launchd plist, setup doc (`brew install supabase/tap/supabase ffmpeg yt-dlp`, `pipx install instaloader`, Docker Desktop).
  - Phase 5 (cloud): Supabase cloud project (`supabase link`, `supabase db push`), Vercel project for web, worker image on Railway, cloud env values, log drain, daily DB backup, CI on GitHub running `make verify`.
- **Validation:** on a clean clone, `make up` brings the whole app up and `make verify` passes; cloud deploy uses the same images and migrations; rollback documented; worker and IG runner restart safely mid-job.

---

## 5. Phases, dependencies and parallelism

```
Phase 0  ORC ............ decisions (1/2 day)
Phase 1  ARC + OPS(local stack) + QA(eval set) ... in parallel (1 to 2 days)
Phase 2  BE || AIE || FE(mocks) ........... in parallel (4 to 6 days), all on local stack
Phase 3  integration on local stack (2 to 3 days)
Phase 4  LOCAL GATE: full run + pilot on 10 hotels, all local (2 days)
Phase 5  promote to cloud: same code, new env values (1 day)
```

### Phase 0: Decisions (ORC with Mo)

| Ticket | Output | Done when |
|---|---|---|
| P0.1 | ADR-001 Instagram strategy | written from section 2 (decision already made) |
| P0.2 | `CONTEXT.md` v1 | rules, stack, glossary, env var names, file spec in under 150 lines |
| P0.3 | Local accounts: Anthropic API key, Google service account + test Shared Drive | keys stored in a password manager, not in chat. Cloud accounts (Supabase, Vercel, Railway) wait until Phase 5 |

### Phase 1: Foundations (parallel)

| Ticket | Owner | Depends | Output |
|---|---|---|---|
| P1.1 | ARC | P0 | migrations, RLS |
| P1.2 | ARC | P0 | shared zod schemas, rules.ts, InstagramSource interface |
| P1.3 | ARC | P1.2 | `docs/API.md`, prompt files |
| P1.4 | OPS | P0 | monorepo, local stack (`make up` / `verify`), Docker Compose, `.env.example` |
| P1.5 | QA | P0 | eval set labels (40 reels) |
| Gate | REV + ORC | all | contracts frozen |

### Phase 2: Build (parallel, no cross-talk; communicate through contracts only)

| Ticket | Owner | Output |
|---|---|---|
| P2.1 | BE | db layer, API routes, QC logic |
| P2.2 | BE | Google Drive/Sheets module |
| P2.3 | AIE | worker loop + job claiming |
| P2.4 | AIE | IG runner: InstagramSource (fixture + live), throttling, circuit breaker |
| P2.5 | AIE | media utils (grid, frames, trim, encode) |
| P2.6 | AIE | runtime agents + quota allocator |
| P2.7 | FE | Hotels, Hotel QC, Review queue, Jobs (on mocks) |
| P2.8 | QA | eval script, unit test gaps |
| Gate | REV | phase-2 review |

### Phase 3: Integration

| Ticket | Owner | Output |
|---|---|---|
| P3.1 | AIE + BE | full job chain incl. rework loop and export (local stack) |
| P3.2 | FE | switch mocks to local API + realtime |
| P3.3 | QA | integration + E2E tests, eval run report |
| P3.4 | AIE | prompt tuning only if eval below target (max 2 iterations) |
| Gate | REV + ORC | end-to-end on 3 real hotels, live mode, local stack |

### Phase 4: Local Gate (nothing goes to cloud before this passes)

| Ticket | Owner | Output |
|---|---|---|
| P4.1 | QA | pilot: 10 real hotels on the local stack (`IG_SOURCE=live`, `LLM_MODE=live`, `EXPORT_TARGET=google` to the test Shared Drive); report approval rate + cost/hotel |
| P4.2 | OPS | clean-clone test: fresh checkout, `make up`, `make verify` green; restart worker and IG runner mid-job, jobs resume |
| P4.3 | REV | phase review on the full diff since Phase 3 |
| Gate | ORC + Mo | `make gate` passes and Mo signs off the pilot clips |

### Phase 5: Promote to cloud

| Ticket | Owner | Output |
|---|---|---|
| P5.1 | OPS | Supabase cloud project: `supabase link`, `supabase db push`, admin user, buckets verified |
| P5.2 | OPS | deploy web to Vercel and worker image to Railway; env values set; logs and daily backup |
| P5.3 | OPS | IG runner `.env` pointed at the cloud Supabase URL (runner stays on the Mac) |
| P5.4 | QA | smoke test: 1 real hotel end to end on cloud |
| P5.5 | ORC | go-live note, known issues, next backlog |

---

## 6. Shared context management (token efficiency)

1. **One context file.** `docs/CONTEXT.md` holds rules, stack, glossary, env names, folder map. Max 150 lines. Every agent prompt starts with it; nothing else is repeated.
2. **Contracts over conversation.** Agents coordinate only through `packages/shared` types and `docs/API.md`. No agent reads another agent's chat.
3. **Handoff notes, not transcripts.** Each agent appends to `HANDOFF.md`: what was built, file paths, env vars, open issues. Max 10 lines.
4. **Scoped reads.** An agent opens only the files listed in its ticket. Use search/grep before opening whole files.
5. **Frozen decisions.** Stack and contracts are not re-discussed. Changes go through a 10-line ADR.
6. **Right-sized models.** Top tier for ARC, AIE and ORC; mid tier for BE, FE, QA, REV; small for OPS and boilerplate.
7. **Review diffs only.** REV gets `git diff` for the phase, not the repo.
8. **Fixtures, not live data, in tests.** Saved JSON for IG responses; no repeated live calls while coding.
9. **Batch questions.** Agents collect blockers and ask ORC once per ticket, not per issue.
10. **Stop rules.** If a ticket exceeds 2x its estimate or 2 failed attempts, the agent stops and reports to ORC instead of looping.

---

## 7. Ticket template (copy for every task)

```
ID: P2.5
Owner: AIE
Goal: media utils for grid, frame sampling, trim/encode
Inputs (read only these): docs/CONTEXT.md, packages/shared/rules.ts, packages/shared/schemas/clip.ts
Output paths: apps/worker/src/media/*.ts, apps/worker/test/media.test.ts
Acceptance:
  - encode() output passes file spec check (9:16, <30s, <10MB, silent, h264)
  - trim() supports up to 2 cuts, straight cuts only
  - tests green
Handoff: 5 lines in HANDOFF.md
Estimate: 0.5 day
```

---

## 8. Validation summary (definition of done)

| Area | Check |
|---|---|
| Contracts | zod schemas shared by web and worker; typecheck passes |
| Pipeline | 3 real hotels end to end; clips meet file spec |
| Quality | eval recall at least 85% on text/logo/stacked/faces; pilot approval rate at least 60% |
| QC loop | needs-editing produces new version; reject pulls next reel of same category |
| Export | Drive links open by link; sheet row has IG + Drive links |
| Security | no client name in repo; secrets in env; RLS on |
| Local | clean clone: `make up` runs the whole app; `make verify` green; pilot passed locally before any cloud deploy |
| Ops | cloud uses the same images and migrations; worker and IG runner resume after restart; daily backup |
| Cost | cost per hotel measured and shown on Jobs page |

---

## 9. Cost and capacity (estimate, confirm in pilot)

- Claude API per hotel: Finder ~1 small call, Scout 1 to 2 vision calls (grid), Inspector 6 to 12 vision calls, Reviser on demand. Target under USD 0.50 per hotel; measure in P2.6.
- Throughput target: about 10 hotels/hour, capped by the single IG account's throttle and daily budget. Adding cloud workers does not raise this; only the IG runner limits it.
- The Mac must be on and awake while sourcing runs (`caffeinate`, or run overnight). The Jobs page shows when the IG runner is offline.

---

## 10. Backlog after MVP

- Multiple reviewers with roles and per-reviewer stats.
- Auto-combine short clips into one story (straight cuts) when a hotel has many 1 to 3 s clips.
- Places & activities and City videos tabs.
- Direct upload into the Client Portal if an API becomes available.
- Learning loop: Mo's remarks added to the eval set weekly.
- Instagram fallback: Graph API Business Discovery for listing reels if the personal account gets restricted.
