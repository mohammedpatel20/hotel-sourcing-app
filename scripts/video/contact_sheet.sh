#!/usr/bin/env bash
# Make a contact sheet (grid of frames) for a quick visual check of a clip:
# spot text, logos, faces, stacked frames, dark parts and fades without watching the whole thing.
# Usage: ./contact_sheet.sh clip.mp4 [frames=12] [cols=6]   -> clip_sheet.jpg
set -euo pipefail
IN="$1"; N="${2:-12}"; COLS="${3:-6}"
ROWS=$(( (N + COLS - 1) / COLS ))
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$IN")
FPS=$(python3 -c "print(${N}/max(${DUR},0.1))")
ffmpeg -y -loglevel error -i "$IN" \
  -vf "fps=${FPS},scale=240:-2,drawtext=text='%{pts\:hms}':x=6:y=6:fontsize=18:fontcolor=yellow:box=1:boxcolor=black@0.6,tile=${COLS}x${ROWS}:padding=4:color=white" \
  -frames:v 1 "${IN%.*}_sheet.jpg"
echo "Saved ${IN%.*}_sheet.jpg (${N} frames over ${DUR}s)"
