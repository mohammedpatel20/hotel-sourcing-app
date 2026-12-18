#!/usr/bin/env bash
# Offline pipeline demo with real processes (P3.1): needs `supabase start` (+ .env from env-from-supabase.sh) and ffmpeg.
# Imports one fixture hotel (ig_hint hotelmi), starts worker + ig-runner natively (tsx; IG_SOURCE=fixture, LLM_MODE=replay,
# EXPORT_TARGET=local), scoped with JOB_HOTEL_IDS to the demo hotel, waits until its clips are pending, prints a summary
# and stops both processes. The demo hotel stays in the DB (status reviewing) so it can be QC'd in the dashboard.
# Usage: scripts/dev/pipeline-demo.sh [handle]   (or: make pipeline-demo)
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] || { echo "no .env: run scripts/dev/env-from-supabase.sh" >&2; exit 1; }
set -a; . ./.env; set +a
curl -fsS -o /dev/null "${SUPABASE_URL}/rest/v1/" -H "apikey: ${SUPABASE_ANON_KEY}" || { echo "supabase not reachable at ${SUPABASE_URL} (supabase start)" >&2; exit 1; }

export IG_SOURCE=fixture LLM_MODE=replay LLM_RECORD=0 EXPORT_TARGET=local
export EXPORT_DIR="$PWD/exports" FIXTURES_DIR="$PWD/fixtures" LOG_PRETTY=0 LOG_LEVEL="${LOG_LEVEL_DEMO:-info}" WORKER_POLL_MS=500
mkdir -p logs
stamp="$(date +%Y%m%d-%H%M%S)"

hotel_id="$(pnpm exec tsx scripts/dev/pipeline-demo.ts import "${1:-hotelmi}" | tail -1)"
echo "demo hotel: $hotel_id"
export JOB_HOTEL_IDS="$hotel_id" IG_RUNNER_ID="ig-runner-demo-$stamp"

pids=()
cleanup() {
  for p in "${pids[@]}"; do kill -TERM "$p" 2>/dev/null || true; done
  for p in "${pids[@]}"; do wait "$p" 2>/dev/null || true; done
  echo "worker + ig-runner stopped (logs: logs/demo-*-$stamp.log)"
}
trap cleanup EXIT INT TERM

node --import tsx apps/worker/src/main.ts > "logs/demo-worker-$stamp.log" 2>&1 & pids+=($!)
node --import tsx apps/ig-runner/src/main.ts > "logs/demo-ig-runner-$stamp.log" 2>&1 & pids+=($!)
echo "worker pid ${pids[0]}, ig-runner pid ${pids[1]}; waiting for pending clips..."

pnpm exec tsx scripts/dev/pipeline-demo.ts wait "$hotel_id" "${DEMO_TIMEOUT_S:-300}"
