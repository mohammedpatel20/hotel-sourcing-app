#!/usr/bin/env bash
# Backup of the HOSTED Supabase project (browser app): schema + data via `supabase db dump` from the linked project.
# Prereq (once): `supabase login` and `supabase link --project-ref <ref>` (asks for the DB password).
# Output: backups/web-YYYYmmdd-HHMMSS/{schema,data}.sql.gz (backups/ is gitignored). public.app_secrets is EXCLUDED
# (Anthropic key; re-enter it after a restore). The dump runs pg_dump in a temporary container started by the CLI;
# it does not touch any other Docker resource.
# Usage: scripts/ops/web-backup.sh   (SUPABASE_DB_PASSWORD in the env avoids the prompt)
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f supabase/.temp/project-ref ] || { echo "not linked: run 'supabase link --project-ref <ref>' first" >&2; exit 1; }
pw=(); [ -n "${SUPABASE_DB_PASSWORD:-}" ] && pw=(--password "$SUPABASE_DB_PASSWORD")
dir="backups/web-$(date +%Y%m%d-%H%M%S)"; mkdir -p "$dir"
supabase db dump --linked ${pw[@]+"${pw[@]}"} -f "$dir/schema.sql"
supabase db dump --linked ${pw[@]+"${pw[@]}"} --data-only --use-copy -x public.app_secrets -f "$dir/data.sql"
gzip "$dir/schema.sql" "$dir/data.sql"
echo "backup written: $dir ($(du -sh "$dir" | cut -f1)), project $(cat supabase/.temp/project-ref)"
