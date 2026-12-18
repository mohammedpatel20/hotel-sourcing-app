#!/usr/bin/env bash
# Create/update .env from `supabase status -o env`, keeping all other values.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -f .env ] || cp .env.example .env

status="$(supabase status -o env)"
get() { printf '%s\n' "$status" | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" | head -1; }
anon="$(get ANON_KEY)"; svc="$(get SERVICE_ROLE_KEY)"; api="$(get API_URL)"
[ -n "$anon" ] && [ -n "$svc" ] || { echo "could not read keys from supabase status" >&2; exit 1; }
api="${api:-http://127.0.0.1:55321}"

setvar() { # name value (values are JWTs/URLs: no '|' or '&')
  if grep -q "^$1=" .env; then
    sed -i '' "s|^$1=.*|$1=$2|" .env
  else
    echo "$1=$2" >> .env
  fi
}
setvar SUPABASE_URL "$api"
setvar NEXT_PUBLIC_SUPABASE_URL "$api"
setvar SUPABASE_ANON_KEY "$anon"
setvar NEXT_PUBLIC_SUPABASE_ANON_KEY "$anon"
setvar SUPABASE_SERVICE_ROLE_KEY "$svc"
echo ".env updated from supabase status"
