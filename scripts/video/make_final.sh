#!/usr/bin/env bash
# Trim one reel and export a delivery-ready final (silent, H.264, 9:16, <30 s, <10 MB).
# Usage:
#   ./make_final.sh input.mp4 output.mp4 [START] [END]
#   START/END in seconds (or hh:mm:ss). Omit to keep the whole clip (still capped at 30 s).
# Examples:
#   ./make_final.sh raw/DVFhtmsgOwA.mp4 finals/H049_Views_1.mp4 0.5 16
#   ./make_final.sh raw/x.mp4 finals/H020_Rooms_1.mp4            # whole clip
set -euo pipefail
IN="$1"; OUT="$2"; START="${3:-0}"; END="${4:-}"
mkdir -p "$(dirname "$OUT")"
RANGE=(-ss "$START")
[[ -n "$END" ]] && RANGE+=(-to "$END")

encode() {  # $1 = crf
  ffmpeg -y -loglevel error "${RANGE[@]}" -i "$IN" -t 30 -an \
    -vf "scale='min(1080,iw)':-2,setsar=1" \
    -c:v libx264 -preset veryfast -crf "$1" -maxrate 4000k -bufsize 8000k \
    -pix_fmt yuv420p -movflags +faststart -r 30 "$OUT"
}
encode 22
# Keep under 10 MB: step CRF up until it fits.
for CRF in 24 26 28; do
  SIZE=$(stat -c%s "$OUT" 2>/dev/null || stat -f%z "$OUT")
  (( SIZE < 10*1024*1024 )) && break
  echo "Over 10 MB ($((SIZE/1024/1024)) MB), re-encoding at CRF $CRF"
  encode "$CRF"
done
"$(dirname "$0")/check_spec.sh" "$OUT"
