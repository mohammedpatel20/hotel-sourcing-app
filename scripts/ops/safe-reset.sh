#!/usr/bin/env bash
# Wipe and reseed THIS project's local database, after a backup and a typed confirmation.
# Set YES=1 to skip the prompt (scripted use). Never touches other Supabase projects.
set -euo pipefail
cd "$(dirname "$0")/../.."
echo "This wipes all local data for project 'hotel-sourcing-app' (hotels, clips, jobs) and reseeds it."
if [ "${YES:-0}" != "1" ]; then
  read -r -p "Type 'reset' to continue: " ans
  [ "$ans" = "reset" ] || { echo "aborted"; exit 1; }
fi
./scripts/ops/backup.sh
supabase db reset
