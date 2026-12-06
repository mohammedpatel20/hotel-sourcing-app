#!/usr/bin/env bash
# Batch-make finals from a CSV of cut decisions.
# CSV columns (header required): input,output,start,end
#   raw/DVFhtmsgOwA.mp4,finals/H049_Views_1.mp4,0.5,16
#   raw/DU8FMKoAeIN.mp4,finals/H049_Surroundings_1.mp4,0,28
# Usage: ./batch_from_csv.sh cuts.csv
set -euo pipefail
DIR="$(dirname "$0")"
tail -n +2 "$1" | while IFS=, read -r IN OUT S E; do
  [[ -z "$IN" ]] && continue
  echo "-> $OUT"
  "$DIR/make_final.sh" "$IN" "$OUT" "${S:-0}" "${E:-}" || echo "!! failed: $OUT"
done
