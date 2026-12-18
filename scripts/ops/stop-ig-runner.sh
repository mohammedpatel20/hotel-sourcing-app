#!/usr/bin/env bash
# Stop the IG runner started by `make up`, only if the pid file still points at our ig-runner process.
# The pid file is emptied (not deleted) once handled.
set -uo pipefail
cd "$(dirname "$0")/../.."
PIDF=logs/ig-runner.pid
PID=$(cat "$PIDF" 2>/dev/null || true)
if [ -z "$PID" ]; then echo "ig-runner not running (no pid recorded)"; exit 0; fi
CMD=$(ps -o command= -p "$PID" 2>/dev/null || true)
if [ -z "$CMD" ]; then echo "ig-runner not running (stale pid $PID)"; : > "$PIDF"; exit 0; fi
case "$CMD" in
  *ig-runner*)
    pkill -TERM -P "$PID" 2>/dev/null
    kill -TERM "$PID" 2>/dev/null
    : > "$PIDF"
    echo "ig-runner stopped (pid $PID)"
    ;;
  *)
    echo "pid $PID is not ig-runner ($CMD); not killing it"
    : > "$PIDF"
    ;;
esac
