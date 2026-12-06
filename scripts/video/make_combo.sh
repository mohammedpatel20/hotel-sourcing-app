#!/usr/bin/env bash
# Join 2-4 short clips with STRAIGHT CUTS (no fades) into one final, for hotels that only have short clips.
# Each segment: path:start:end (seconds). Order = story order (arrival -> view -> room ...).
# Usage:
#   ./make_combo.sh finals/H007_Unique_1.mp4 raw/a.mp4:0:4 raw/b.mp4:1.2:6 raw/c.mp4:0:5
# Rules: every segment must be different, no repeated empty space, never a single static shot.
set -euo pipefail
OUT="$1"; shift
TMP=$(mktemp -d)
LIST="$TMP/list.txt"; : > "$LIST"
i=0
for SEG in "$@"; do
  IFS=: read -r P S E <<< "$SEG"
  ffmpeg -y -loglevel error -ss "$S" -to "$E" -i "$P" -an \
    -vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,fps=30" \
    -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p "$TMP/seg$i.mp4"
  echo "file '$TMP/seg$i.mp4'" >> "$LIST"; i=$((i+1))
done
mkdir -p "$(dirname "$OUT")"
ffmpeg -y -loglevel error -f concat -safe 0 -i "$LIST" -t 30 -an \
  -c:v libx264 -preset veryfast -crf 22 -maxrate 4000k -bufsize 8000k \
  -pix_fmt yuv420p -movflags +faststart -r 30 "$OUT"
rm -rf "$TMP"
"$(dirname "$0")/check_spec.sh" "$OUT"
