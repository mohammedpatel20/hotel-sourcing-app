# Hotel Video Sourcing Platform: Development Plan

Plug Media internal. Confidential: never put the client's name in code, repos, prompts or UI. Use `CLIENT` / "Client Portal" everywhere.

Version 1.0 | Owner: Mohammed Patel | Status: Ready to execute

---

## 0. How to use this document

1. The **Orchestrator** (a human or the lead AI session) runs the phases in order and starts agents only when their inputs exist.
2. Every agent reads **only** `CONTEXT.md` plus the files listed under its "Inputs". Nothing else is pasted into its prompt.
3. Every agent finishes by writing its deliverables to the repo and a 5 to 10 line entry in `HANDOFF.md`. The next agent reads that entry, not the previous agent's conversation.
4. A task is done only when its "Validation" checks pass.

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

## 2. Critical risk to resolve before coding (Phase 0 gate)

**Instagram access.** Automated scraping is against Instagram's terms; bot accounts get rate limited or banned. Pick ONE strategy in Phase 0 and record it in `CONTEXT.md`:

| Option | Pros | Cons |
|---|---|---|
| A. Headless browser with a dedicated logged-in account at human pace (Playwright) | Works today, same method used manually | ToS risk, account bans, needs throttling |
| B. Third-party data provider (e.g. Apify Instagram scraper) | Fast, no browser to maintain | Paid per request, still a grey area |
| C. Client Portal supplies candidate reel URLs | Cleanest | Depends on the client |

Default if no decision: **B for discovery + A only for download**, behind an `InstagramSource` interface so it can be swapped without touching other code.

---

## 3. Architecture

```
                +--------------------+
  Mo (browser)  |  QC Dashboard      |  Next.js 15 (Vercel)
  ------------> |  /hotels /qc /jobs |
                +---------+----------+
                          | Supabase JS (auth + realtime)
                +---------v----------+
                |  Supabase          |  Postgres + Auth + Storage
                |  tables + queues   |
                +---------+----------+
                          | poll jobs table (or pg_notify)
                +---------v----------+        +------------------+
                |  Worker service    |------->|  Claude API      |
                |  Node 20 + ffmpeg  |        |  (vision + tools)|
                |  + Playwright      |        +------------------+
                |  (Railway / Cloud  |------->  InstagramSource
                |   Run container)   |------->  Google Drive + Sheets API
                +--------------------+
```

**Stack (fixed, do not re-debate):** TypeScript everywhere, pnpm monorepo, Next.js 15 App Router + Tailwind + shadcn/ui, Supabase (Postgres, Auth, Storage, Realtime), Node worker with ffmpeg + Playwright in Docker, Anthropic SDK, Google APIs (service account), Vitest + Playwright Test.

**Repo layout:**

```
/apps/web            Next.js dashboard
/apps/worker         job runner, sourcing agents, ffmpeg
/packages/shared     types, zod schemas, rules.ts (quotas, rejects), prompts/
/supabase            migrations, seed.sql
/docs                CONTEXT.md, HANDOFF.md, ADR-*.md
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
      scout_category, scout_rejects text[], picked boolean)
clips(id, hotel_id, reel_ids text[], category, slot int, cuts jsonb,
      storage_path, drive_url, duration_s, size_bytes,
      qc_status text default 'pending',   -- pending|approved|needs_editing|rejected
      rating int, remark text, version int default 1, created_at)
jobs(id, type text, payload jsonb, status text, attempts int,
     error text, created_at, started_at, finished_at)
events(id, entity, entity_id, kind, data jsonb, created_at)   -- audit log
```

Job types: `find_account`, `scout_reels`, `inspect_and_cut`, `revise_clip`, `export_hotel`.

### 3.3 Core flows

1. **Import** -> rows in `hotels` -> enqueue `find_account`.
2. `find_account` -> sets handle/type -> if hotel/chain enqueue `scout_reels`, else verdict `not_found`.
3. `scout_reels` -> stores `reels`, computes coverage; usable >= 5 -> `go`, picks candidates per quota -> enqueue one `inspect_and_cut` per pick.
4. `inspect_and_cut` -> frames -> Clip Inspector -> ffmpeg -> Storage -> `clips` row (`pending`).
5. **QC** (Mo): approve / needs editing (remark) / reject (remark).
   - needs editing -> `revise_clip` (same reel, new cuts, version+1).
   - reject -> next best reel of same category -> `inspect_and_cut`.
6. Hotel has all slots approved (or no more candidates) -> `export_hotel` -> Drive + Sheet.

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
| OPS | DevOps (CI/CD, deploy) | Phases 1 and 4 | small |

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
  2. Supabase migration SQL for section 3.2 + RLS (single admin role for MVP).
  3. `packages/shared`: zod schemas for all tables, job payloads, runtime agent outputs; `rules.ts` (quotas, verdict threshold, file spec); `InstagramSource` interface.
  4. API contract `docs/API.md`: route handlers used by FE (list hotels, list clips by hotel, QC action, import, job status).
  5. Prompt files `packages/shared/prompts/{finder,scout,inspector,reviser,rules}.md` with JSON schemas.
- **Deliverables:** the files above, compiling with `pnpm -w typecheck`.
- **Inputs:** `CONTEXT.md`, this plan sections 1 to 3.
- **Handoff:** to BE, AIE, FE in parallel. Contracts are frozen after Phase 1; changes need an ADR approved by ORC.
- **Validation:** migrations apply on a fresh Supabase; zod schemas round-trip sample fixtures; REV approves.

### 4.3 BE: Backend engineer

- **Responsibilities:** data layer, API routes, auth, Google integrations, job enqueue.
- **Tasks:**
  1. Supabase client + typed queries in `apps/web/lib/db`.
  2. API route handlers per `docs/API.md` (import CSV, QC action, list endpoints).
  3. QC action logic: status change, enqueue `revise_clip` or replacement, version bump, `events` log.
  4. Google Drive + Sheets module in `packages/shared/google` (service account): create hotel folder, upload, set anyone-with-link view, append/update sheet row.
  5. `export_hotel` job handler (lives in worker, uses the shared module).
- **Inputs:** `CONTEXT.md`, `packages/shared/*`, `docs/API.md`.
- **Outputs:** code + unit tests, `HANDOFF.md` entry listing endpoints and env vars.
- **Depends on:** ARC. **Parallel with:** AIE, FE.
- **Validation:** Vitest passes; QC action is idempotent (double click does not double enqueue); Drive file is viewable by link.

### 4.4 AIE: AI pipeline engineer

- **Responsibilities:** worker service and all runtime agents.
- **Tasks:**
  1. Worker loop: claim job (`FOR UPDATE SKIP LOCKED`), run handler, retry with backoff (max 3), write `events`.
  2. `InstagramSource` implementation per ADR-001: `findAccounts(name, city)`, `listReels(handle, limit)`, `download(code)`. Throttle (1 request per 3 to 6 s, jitter), session reuse.
  3. Media utils: cover grid builder, frame sampler (`ffmpeg -ss` at 10/30/50/70/90%), trimmer/concat with file spec, size check and re-encode loop.
  4. Runtime agents (Finder, Scout, Clip Inspector, Reviser) with cached rules prompt, JSON outputs validated by zod, one retry on schema failure.
  5. Quota allocator (pure function): picks reels per category by priority and score.
- **Inputs:** `CONTEXT.md`, `packages/shared/*`, ADR-001, prompt files.
- **Outputs:** `apps/worker` + Dockerfile, `HANDOFF.md` entry with token cost per hotel measured on 3 hotels.
- **Depends on:** ARC. **Parallel with:** BE, FE.
- **Validation:** end-to-end on 3 real hotels produces clips meeting the file spec; average cost per hotel logged; no clip contains a hard-reject issue in the QA eval set at a rate above 20%.

### 4.5 FE: Frontend engineer

- **Responsibilities:** QC dashboard.
- **Screens:**
  1. **Hotels** table: ID, name, IG handle (link), verdict badge, coverage %, clips approved x/10, status; filters; Import button.
  2. **Hotel QC** page: 6 category columns, clip cards with inline vertical player, IG link, version, Approve / Needs editing / Reject, rating 1 to 5, remark box; keyboard shortcuts (A, E, R, 1 to 5, J/K next/prev).
  3. **Review queue**: all `pending` clips across hotels, one at a time, fastest path for Mo.
  4. **Jobs** page: running/failed jobs with error and retry button.
- **Inputs:** `CONTEXT.md`, `docs/API.md`, `packages/shared/schemas`. Build against MSW mocks generated from schemas until BE is ready.
- **Outputs:** `apps/web` pages + components, Playwright smoke tests, `HANDOFF.md` entry.
- **Depends on:** ARC. **Parallel with:** BE, AIE.
- **Validation:** realtime update when a job finishes; QC action under 300 ms perceived; works at 1366x768 and on mobile width for quick reviews.

### 4.6 QA: QA engineer

- **Responsibilities:** tests and the quality eval set.
- **Tasks:**
  1. Build `eval/` set: 40 labelled reels from the trial batch (20 approved, 20 with known rejects: text, logo, stacked, dark, faces, swimwear, static). Store codes + labels only, not videos.
  2. Eval script: runs Scout + Clip Inspector on the set, outputs precision/recall per reject type.
  3. Integration tests: import -> find -> scout -> inspect -> QC -> revise -> export, with `InstagramSource` mocked.
  4. Playwright E2E for QC screen.
- **Inputs:** `CONTEXT.md`, `packages/shared`, `HANDOFF.md` entries from BE/AIE/FE.
- **Depends on:** Phase 2 deliverables (starts eval set in Phase 1 in parallel).
- **Validation:** eval reject recall at least 85% on text/logo/stacked/faces; all tests green in CI.

### 4.7 REV: Code reviewer

- **Responsibilities:** one review pass per phase on the diff only.
- **Checklist:** contract adherence (zod/API), no client name anywhere, secrets only in env, RLS on, job idempotency, ffmpeg command injection safe (no shell string building), prompt outputs validated, token rules followed (image grids, caching, max_tokens).
- **Inputs:** the phase diff + `CONTEXT.md`. Never the whole repo.
- **Output:** `docs/reviews/phase-N.md` with Must-fix / Should-fix lists (max 20 items).
- **Validation:** all Must-fix closed before ORC passes the gate.

### 4.8 OPS: DevOps

- **Tasks:** Phase 1: GitHub repo, pnpm workspace, CI (typecheck, lint, test). Phase 4: Vercel project, Supabase prod project, worker container on Railway or Cloud Run, env var docs, log drain, daily DB backup.
- **Validation:** one-click deploy from `main`; rollback documented; worker restarts safely mid-job.

---

## 5. Phases, dependencies and parallelism

```
Phase 0  ORC ............ decisions (1/2 day)
Phase 1  ARC + OPS + QA(eval set) ........ in parallel (1 to 2 days)
Phase 2  BE || AIE || FE(mocks) ........... in parallel (4 to 6 days)
Phase 3  integration: AIE+BE wire jobs, FE switches to real API (2 to 3 days)
Phase 4  QA full run, REV, OPS deploy, pilot on 10 hotels (2 days)
```

### Phase 0: Decisions (ORC with Mo)
| Ticket | Output | Done when |
|---|---|---|
| P0.1 | ADR-001 Instagram strategy | Mo picks A, B or C |
| P0.2 | `CONTEXT.md` v1 | rules, stack, glossary, env var names, file spec in under 150 lines |
| P0.3 | Accounts: Anthropic, Supabase, Vercel, Google service account, (Apify) | keys stored in a password manager, not in chat |

### Phase 1: Foundations (parallel)
| Ticket | Owner | Depends | Output |
|---|---|---|---|
| P1.1 | ARC | P0 | migrations, RLS |
| P1.2 | ARC | P0 | shared zod schemas, rules.ts, InstagramSource interface |
| P1.3 | ARC | P1.2 | `docs/API.md`, prompt files |
| P1.4 | OPS | P0 | monorepo, CI |
| P1.5 | QA | P0 | eval set labels (40 reels) |
| Gate | REV + ORC | all | contracts frozen |

### Phase 2: Build (parallel, no cross-talk; communicate through contracts only)
| Ticket | Owner | Output |
|---|---|---|
| P2.1 | BE | db layer, API routes, QC logic |
| P2.2 | BE | Google Drive/Sheets module |
| P2.3 | AIE | worker loop + job claiming |
| P2.4 | AIE | InstagramSource impl + throttling |
| P2.5 | AIE | media utils (grid, frames, trim, encode) |
| P2.6 | AIE | runtime agents + quota allocator |
| P2.7 | FE | Hotels, Hotel QC, Review queue, Jobs (on mocks) |
| P2.8 | QA | eval script, unit test gaps |
| Gate | REV | phase-2 review |

### Phase 3: Integration
| Ticket | Owner | Output |
|---|---|---|
| P3.1 | AIE + BE | full job chain incl. rework loop and export |
| P3.2 | FE | switch mocks to API + realtime |
| P3.3 | QA | integration + E2E tests, eval run report |
| P3.4 | AIE | prompt tuning only if eval below target (max 2 iterations) |
| Gate | REV + ORC | end-to-end on 3 real hotels |

### Phase 4: Release
| Ticket | Owner | Output |
|---|---|---|
| P4.1 | OPS | prod deploy, env, backups, logs |
| P4.2 | QA | pilot: 10 hotels, report approval rate + cost/hotel |
| P4.3 | ORC | go-live note, known issues, next backlog |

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
| Ops | deploy from main; worker resumes after restart; daily backup |
| Cost | cost per hotel measured and shown on Jobs page |

---

## 9. Cost and capacity (estimate, confirm in pilot)

- Claude API per hotel: Finder ~1 small call, Scout 1 to 2 vision calls (grid), Inspector 6 to 12 vision calls, Reviser on demand. Target under USD 0.50 per hotel; measure in P2.6.
- Throughput target: 10 hotels/hour per worker with IG throttling; scale by adding workers and IG sessions only if ADR-001 allows.

---

## 10. Backlog after MVP

- Multiple reviewers with roles and per-reviewer stats.
- Auto-combine short clips into one story (straight cuts) when a hotel has many 1 to 3 s clips.
- Places & activities and City videos tabs.
- Direct upload into the Client Portal if an API becomes available.
- Learning loop: Mo's remarks added to the eval set weekly.
