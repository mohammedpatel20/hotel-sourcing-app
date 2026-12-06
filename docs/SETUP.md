# SETUP

## Prerequisites (macOS)
- Docker Desktop (running), Node 24, pnpm 12 (`corepack enable`)
- `brew install supabase/tap/supabase ffmpeg yt-dlp instaloader`
- `pnpm install` at repo root

## First run
```
pnpm install
make up RESET=1     # supabase start + db reset (migrations + seed) + .env + web + worker + ig-runner
```
`make up` writes `.env` from `.env.example` plus keys from `supabase status -o env`
(`scripts/dev/env-from-supabase.sh`; other values in `.env` are kept).
Login: `admin@local.test` / `admin12345`.

## Daily commands
| Command | What |
|---|---|
| `make up` | start everything (data kept; `RESET=1` wipes and reseeds) |
| `make down` | stop compose, ig-runner and Supabase (data kept) |
| `make reset` | `supabase db reset` |
| `make logs` | follow web + worker (compose) and `logs/ig-runner.log` |
| `make ps` | container, ig-runner and Supabase status |
| `make verify` | typecheck + lint + unit tests |
| `make gate` | Local Gate: prerequisites, stack, tests, integration, pipeline, Playwright smoke, live-readiness (PENDING), secrets hygiene (`scripts/ops/gate.sh`, logs in `logs/gate-*`) |
| `make backup` | pg_dump of this project's DB to `backups/` (see docs/RUNBOOK.md) |
| `pnpm test:integration` | integration tests (need the local stack) |

Optional: `scripts/dev/install-ig-runner-service.sh` renders a launchd plist into `~/Library/LaunchAgents` (does not load it; it prints the `launchctl` commands).

## URLs
- Dashboard http://localhost:3100
- Supabase API http://127.0.0.1:55321, Studio http://127.0.0.1:55323
- Local mail inbox (Mailpit) http://127.0.0.1:55324 (confirm with `supabase status`)

## Logging
All services use pino (`createLogger` from `@hsa/shared/logger`). Locally `LOG_PRETTY=1` gives readable output, `LOG_LEVEL=debug`. In production set `LOG_PRETTY=0` for JSON. View with `make logs`, or one service: `docker compose logs -f worker`, `tail -f logs/ig-runner.log`.

## Troubleshooting
- **Port already allocated**: this project uses the 553xx range; if another service holds one, change it in `supabase/config.toml`.
- **Containers cannot reach Supabase**: containers use `http://host.docker.internal:55321`; the browser uses `127.0.0.1:55321`. Check `.env` keys are filled (`./scripts/dev/env-from-supabase.sh`).
- **Native module errors in containers**: node_modules live in named Docker volumes. After dependency changes run `docker compose down -v && make up`.
- **ig-runner not running**: check `logs/ig-runner.log` and `logs/ig-runner.pid`.
- **Lint fails with a typescript-eslint TS-version error**: keep typescript pinned to 5.9 (workspace root).

## Operations
Daily operation, IG breaker, live mode, backups and the cloud checklist: `docs/RUNBOOK.md`. Restart-safety test: `pnpm exec tsx scripts/ops/restart-test.ts [worker|ig-runner|both]` (~2.5 min each, own test hotel, cleaned up).
- **Integration deadlock flake**: see docs/reports/phase-4-prep.md (job-loop test `two loops never claim the same job`).
