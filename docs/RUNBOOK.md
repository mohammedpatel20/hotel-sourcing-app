# RUNBOOK (daily operation, for Mo)

Everything runs on this Mac. Docker Desktop must be open and the Mac awake while sourcing runs (`caffeinate -dimsu &` or run overnight).

## Start / stop
| Task | Command |
|---|---|
| Start everything (Supabase, web, worker, IG runner) | `make up` |
| Stop everything (data is kept) | `make down` |
| Is it running? | `make ps` |
| Wipe and reseed the DB (destroys data!) | `make up RESET=1` / `make reset` |
| Dashboard | http://localhost:3100 (login `admin@local.test` / `admin12345`) |
| Studio (DB browser) | http://127.0.0.1:55323 |

Never use `docker compose down -v`, `docker system prune` or stop other Supabase projects: other apps live on this machine.

## Logs
- `make logs`: follows the web + worker containers and `logs/ig-runner.log`.
- One service: `docker compose logs -f worker`, `tail -f logs/ig-runner.log`.
- Logs are JSON when `LOG_PRETTY=0`. Each line has `jobId`, `jobType`, `hotelId`. Search a hotel: `grep <hotelId> logs/ig-runner.log`.
- The Jobs page in the dashboard shows queued/running/failed jobs, runner heartbeat and LLM cost per hotel.

## IG runner paused (circuit breaker)
The runner pauses for 3 h when Instagram asks for a challenge/login or rate limits, or when the daily budget (`IG_DAILY_BUDGET`, 300 requests) is used up. Symptoms: Jobs page shows the runner "paused until ...", `list_reels`/`download_reel` jobs wait (queued, `not_before` in the future), `runner_paused` event.
1. Open Instagram in Chrome with the sourcing account, solve any challenge/login, browse for a minute.
2. Do not retry in a loop. The breaker closes by itself when `paused_until` passes (the runner posts `runner_resumed`).
3. To resume earlier (only after step 1): in Studio SQL editor run
   `update runners set status='online', paused_until=null where id like 'ig-runner%'; update jobs set not_before=now() where status='queued' and runner='local';`
4. Runner dead? `make ps`; restart it with `make up` (starts only what is missing). It resumes unfinished jobs on its own (see below).

## Failed jobs, restarts
- Jobs retry automatically (backoff 30 s, 60 s, 120 s, max 3 attempts). Permanently failed jobs show on the Jobs page with the error.
- Retry one: Jobs page -> Retry (or `POST /api/jobs/:id/retry`). Reset attempts and requeue by SQL: `select retry_job('<job id>');`
- Worker or IG runner crashed or was killed: just restart it (`make up`). A job that was running is requeued automatically about 2 minutes after the last heartbeat (tested with kill -9, see docs/reports/phase-4-prep.md). No duplicate clips are created. The same job shows `attempts` +1.
- Enqueue by hand: `pnpm exec tsx scripts/dev/enqueue.ts <type> '{"portalId":"H020"}'`.
- A slot job (download / inspect / revise) that fails for good marks that slot **unfilled**; the hotel still finishes and exports with the clips it has (migration 000008). Retry the failed job first if you want that slot filled.
- A failed **export** leaves the hotel in `exporting`. Fix the cause (usually Google keys or Drive access), then Retry the `export_hotel` job on the Jobs page.
- `make reset` / `make up RESET=1` now ask you to type `reset` and take a backup (`backups/`) before wiping local data.

## Live mode: add keys, switch modes
Edit `.env` (never commit it; it is gitignored), then `make up` (recreates web/worker with the new env). `scripts/dev/env-from-supabase.sh` keeps your values.

| Variable | Values | Needs |
|---|---|---|
| `IG_SOURCE` | `fixture` (default), `live` | Chrome logged in to the sourcing Instagram account (cookies read from Chrome); runner restart |
| `LLM_MODE` | `replay` (default), `live` | `ANTHROPIC_API_KEY`; costs money (target < USD 0.50/hotel); `LLM_RECORD=1` saves responses to fixtures |
| `EXPORT_TARGET` | `local` (default, `./exports` folder + CSV), `google` | `GOOGLE_APPLICATION_CREDENTIALS` (path to the service-account JSON, outside the repo), `GOOGLE_SHARED_DRIVE_ID`, `GOOGLE_SHEET_ID`; service account must be a member of the Shared Drive and editor of the Sheet |

The IG runner runs natively on the Mac: stop and start it after changing `.env` (`kill $(cat logs/ig-runner.pid)` then `make up`). `make gate` shows which live prerequisites are still PENDING. Check cost after the first live hotel on the Jobs page before running a batch.

## Backup of local data
`make backup` writes `backups/hsa-<timestamp>.sql.gz` (a `pg_dump` of THIS project's `public` schema, taken inside `supabase_db_hotel-sourcing-app` on its port 55322; `backups/` is gitignored). Run it before `make reset`/`RESET=1` and at the end of each work day. Keep copies off this Mac too.
Restore (into a stopped-worker stack): `gunzip -c backups/<file>.sql.gz | docker exec -i supabase_db_hotel-sourcing-app psql -U postgres -d postgres`.
Not included: login users (auth schema; recreate with `make up RESET=1` seed) and storage files (raw/clips/frames). Approved clips are also in `./exports/`.

## Phase 5 promotion checklist (cloud)
Only after `make gate` passes and Mo signed off the pilot clips.
- [ ] `make gate`: no FAIL; all PENDING items resolved or accepted; manual client-name check done (the client's name appears nowhere).
- [ ] Supabase cloud project: `supabase link`, `supabase db push` (migrations 000001-000006+), admin user created, buckets `raw`/`clips`/`frames` private and verified.
- [ ] **Disable signup in the cloud project** (Auth settings: signups off, email provider signups off; local config already has `enable_signup = false`; ADR-002 section 7). Create the admin user through the dashboard only.
- [ ] REV **S2**: revoke worker-only RPCs (`claim_job`, `complete_job`, `fail_job`, `touch_job`, `requeue_stale_jobs`, `pause_runner_jobs`, `replace_clip_reel`, `check_hotel_complete`) from `authenticated`; confirm only `enqueue_job`, `retry_job`, `apply_qc_action` remain (migration 000006 did this locally: re-verify on cloud with a non-service session; `apply_qc_action` user comes from `auth.uid()`).
- [ ] REV **S5**: web deployment gets only URL + anon key (no service-role, Anthropic or Google secrets). Worker image gets the secrets. Verify in the Vercel/Railway env lists.
- [ ] REV **S9**: Google exporter `shareAnyoneReader` makes every folder/clip "anyone with the link". Mo confirms this is wanted for the Client Portal; otherwise restrict before the first cloud export.
- [ ] Set `LOG_PRETTY=0`, `LOG_LEVEL=info`, `NEXT_PUBLIC_API_MOCKS` unset, `NODE_ENV=production` for web.
- [ ] Web on Vercel, worker image on Railway (same Docker image as local); secrets only in the platform env, not in the repo.
- [ ] IG runner `.env` points at the cloud Supabase URL and service-role key (runner stays on the Mac); stop the local worker first so two workers do not share jobs.
- [ ] Daily backup of the cloud DB scheduled (Supabase backups or `pg_dump` cron); restore tested once.
- [ ] Smoke test: 1 real hotel end to end on cloud (QA P5.4), then go-live note.
