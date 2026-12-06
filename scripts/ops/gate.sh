#!/usr/bin/env bash
# Local Gate (P4.0): prerequisites, stack, typecheck/lint/unit, integration, pipeline, Playwright mock smoke,
# live-readiness (PENDING, no money spent, no Instagram calls), secrets hygiene. Exit 1 only on FAIL.
# Usage: scripts/ops/gate.sh   (or: make gate).  GATE_SKIP_SLOW=1 skips integration/pipeline/playwright.
set -uo pipefail
cd "$(dirname "$0")/../.."
mkdir -p logs
LOGDIR="logs/gate-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$LOGDIR"
ROWS=(); FAILS=0; PENDINGS=0
WEB_PORT="${GATE_WEB_PORT:-3190}"; E2E_PORT_GATE="${GATE_E2E_PORT:-3191}"
WEB_PID=""

row() { # status name detail
  ROWS+=("$1|$2|$3"); [ "$1" = FAIL ] && FAILS=$((FAILS+1)); [ "$1" = PENDING ] && PENDINGS=$((PENDINGS+1)); printf '  [%s] %s %s\n' "$1" "$2" "$3"
}
run() { # name logfile cmd...   (retries once on failure, records the retry)
  local name="$1" lf="$LOGDIR/$2.log"; shift 2
  local t0=$SECONDS
  if "$@" >"$lf" 2>&1; then row PASS "$name" "($((SECONDS-t0))s)"; return 0; fi
  echo "  ... $name failed, retrying once (flakiness check)"; local t1=$SECONDS
  if "$@" >"$lf.retry" 2>&1; then row PASS "$name" "(passed on retry; first run failed, see $lf) ($((SECONDS-t1))s)"; return 0; fi
  row FAIL "$name" "(see $lf.retry)"; return 1
}
cleanup() { [ -n "$WEB_PID" ] && { pkill -P "$WEB_PID" 2>/dev/null; kill "$WEB_PID" 2>/dev/null; wait "$WEB_PID" 2>/dev/null; }; true; }
trap cleanup EXIT INT TERM

echo "== 1. machine prerequisites"
for c in node pnpm docker supabase ffmpeg yt-dlp instaloader; do
  if command -v "$c" >/dev/null 2>&1; then row PASS "prereq:$c" "$(command -v "$c")"; else row FAIL "prereq:$c" "not installed (see docs/SETUP.md)"; fi
done
if docker info >/dev/null 2>&1; then row PASS "prereq:docker-daemon" ""; else row FAIL "prereq:docker-daemon" "Docker Desktop not running"; fi

echo "== 2. supabase status (this project)"
SB_OK=0
if supabase status >"$LOGDIR/supabase-status.log" 2>&1 && [ -f .env ]; then
  set -a; . ./.env; set +a
  if curl -fsS -m 10 -o /dev/null "${SUPABASE_URL:-http://127.0.0.1:55321}/rest/v1/" -H "apikey: ${SUPABASE_ANON_KEY:-x}"; then SB_OK=1; row PASS "supabase" "running, REST reachable"; else row FAIL "supabase" "status ok but REST unreachable"; fi
else row FAIL "supabase" "not running or no .env (make up)"; fi

echo "== 3. static + unit"
run "typecheck" typecheck pnpm typecheck
run "lint" lint pnpm lint
run "unit tests" unit pnpm test

if [ "${GATE_SKIP_SLOW:-0}" = 1 ] || [ "$SB_OK" = 0 ]; then
  for n in "integration" "pipeline" "playwright mock smoke"; do row FAIL "$n" "skipped ($([ "$SB_OK" = 0 ] && echo no supabase || echo GATE_SKIP_SLOW))"; done
else
  echo "== 4. integration (temporary web dev server on :$WEB_PORT)"
  if lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    echo "  port $WEB_PORT already served by someone else; reusing it (not stopped afterwards)"
  else
    (cd apps/web && exec pnpm exec next dev -p "$WEB_PORT") >"$LOGDIR/web-dev.log" 2>&1 & WEB_PID=$!
    for _ in $(seq 1 60); do curl -s -m 3 -o /dev/null "http://localhost:$WEB_PORT/login" && break; sleep 2; done
    curl -s -m 60 -o /dev/null "http://localhost:$WEB_PORT/api/hotels" || true   # warm the compile of API routes
  fi
  API_BASE="http://localhost:$WEB_PORT" run "integration tests" integration pnpm test:integration
  cleanup; WEB_PID=""
  echo "== 5. pipeline e2e"
  run "pipeline e2e" pipeline pnpm test:pipeline
  echo "== 6. Playwright mock smoke (port $E2E_PORT_GATE)"
  E2E_PORT="$E2E_PORT_GATE" run "playwright mock smoke" playwright pnpm --filter @hsa/web exec playwright test
fi

echo "== 7. live readiness (PENDING is not a failure)"
pend() { row PENDING "$1" "$2"; }
[ -n "${ANTHROPIC_API_KEY:-}" ] && row PASS "live:anthropic-key" "set" || pend "live:anthropic-key" "ANTHROPIC_API_KEY empty in .env"
if [ -n "${GOOGLE_APPLICATION_CREDENTIALS:-}" ] && [ -f "$GOOGLE_APPLICATION_CREDENTIALS" ]; then row PASS "live:google-credentials" "file exists"; else pend "live:google-credentials" "GOOGLE_APPLICATION_CREDENTIALS unset or file missing"; fi
[ -n "${GOOGLE_SHARED_DRIVE_ID:-}" ] && row PASS "live:shared-drive-id" "set" || pend "live:shared-drive-id" "GOOGLE_SHARED_DRIVE_ID empty"
[ -n "${GOOGLE_SHEET_ID:-}" ] && row PASS "live:sheet-id" "set" || pend "live:sheet-id" "GOOGLE_SHEET_ID empty"
if [ -f eval/reels.labels.csv ]; then
  n=$(grep -c TODO eval/reels.labels.csv || true)
  [ "$n" = 0 ] && row PASS "live:eval-labels" "no TODO rows" || pend "live:eval-labels" "$n TODO rows in eval/reels.labels.csv (Mo labels needed)"
else pend "live:eval-labels" "eval/reels.labels.csv missing"; fi
if [ -d "$HOME/Library/Application Support/Google/Chrome" ]; then row PASS "live:chrome-profile" "Chrome profile dir exists (login state not verified; no Instagram call made)"; else pend "live:chrome-profile" "Chrome profile dir missing; log in to Instagram in Chrome"; fi

echo "== 8. secrets hygiene"
if git check-ignore -q .env; then row PASS "secrets:.env-ignored" ""; else row FAIL "secrets:.env-ignored" ".env is not gitignored"; fi
bad=$( { git ls-files -co --exclude-standard; } | grep -Ei '(service-account|credentials).*\.json$|\.json\.key$|cookies.*\.txt$|\.session$|^session-|\.har$|(^|/)\.env($|\.[^e])' || true)
if [ -z "$bad" ]; then row PASS "secrets:no-secret-files" "none tracked or unignored"; else row FAIL "secrets:no-secret-files" "$(echo $bad | tr '\n' ' ')"; fi
row PENDING "secrets:client-name" "MANUAL: confirm the client's name appears nowhere (repo, data, prompts, commits, UI)"

echo; echo "================ LOCAL GATE ================"
printf '%-8s %-28s %s\n' STATUS CHECK DETAIL
for r in "${ROWS[@]}"; do IFS='|' read -r s n d <<<"$r"; printf '%-8s %-28s %s\n' "$s" "$n" "$d"; done
echo "-------------------------------------------"
echo "FAIL: $FAILS   PENDING: $PENDINGS   logs: $LOGDIR"
[ "$FAILS" = 0 ] && echo "GATE (local checks): PASS" || echo "GATE: FAIL"
[ "$FAILS" = 0 ]
