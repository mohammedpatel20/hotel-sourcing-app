#!/usr/bin/env bash
# Backup of THIS project's local database (pg_dump inside its own db container; never touches other projects).
# Output: backups/hsa-YYYYmmdd-HHMMSS.sql.gz (gitignored). Storage files (raw/clips/frames) live in the Supabase storage
# volume and are not included; clips are re-creatable from the DB + Instagram, approved ones are in exports/.
set -euo pipefail
cd "$(dirname "$0")/../.."
C=supabase_db_hotel-sourcing-app
docker inspect -f '{{.State.Running}}' "$C" 2>/dev/null | grep -q true || { echo "$C not running (make up)" >&2; exit 1; }
mkdir -p backups
out="backups/hsa-$(date +%Y%m%d-%H%M%S).sql.gz"
docker exec "$C" pg_dump -U postgres -d postgres --clean --if-exists --no-owner --schema=public | gzip > "$out"
echo "backup written: $out ($(du -h "$out" | cut -f1))"
ls -1t backups/hsa-*.sql.gz | tail -n +15 | while read -r f; do echo "keeping 14 newest; old backup: $f (delete manually)"; done
