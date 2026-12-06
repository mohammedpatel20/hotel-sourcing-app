#!/usr/bin/env bash
# Check that finals meet the delivery spec. Usage: ./check_spec.sh file1.mp4 [file2.mp4 ...]
# Spec: vertical, >= 720 px wide, <= 30 s, < 10 MB, H.264, no audio.
set -uo pipefail
FAIL=0
for F in "$@"; do
  IFS=, read -r C W H <<< "$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height -of csv=p=0 "$F")"
  D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$F")
  A=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$F" | wc -l)
  S=$(stat -c%s "$F" 2>/dev/null || stat -f%z "$F")
  ISSUES=()
  (( H > W )) || ISSUES+=("not vertical ${W}x${H}")
  (( W >= 720 )) || ISSUES+=("width ${W} < 720")
  python3 -c "import sys; sys.exit(0 if float('$D')<=30.5 else 1)" || ISSUES+=("duration ${D}s > 30")
  (( S < 10485760 )) || ISSUES+=("size $((S/1048576)) MB >= 10")
  [[ "$C" == "h264" ]] || ISSUES+=("codec $C")
  (( A == 0 )) || ISSUES+=("has audio")
  if (( ${#ISSUES[@]} )); then FAIL=1; echo "FAIL $F: ${ISSUES[*]}"
  else python3 -c "print(f\"OK   $F  ${W}x${H}  {float('$D'):.1f}s  {$S/1048576:.1f} MB\")"; fi
done
exit $FAIL
