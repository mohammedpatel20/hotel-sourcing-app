#!/bin/sh
# Synthetic fixtures for @hsa/media-web Playwright tests. Idempotent: skips files that exist.
# Usage: sh test/make-fixtures.sh   (from packages/media-web)
set -eu
FFMPEG="${FFMPEG:-/opt/homebrew/bin/ffmpeg}"
[ -x "$FFMPEG" ] || FFMPEG=ffmpeg
DIR="$(cd "$(dirname "$0")" && pwd)/fixtures"
mkdir -p "$DIR"
ENC="-c:v libx264 -preset veryfast -crf 23 -pix_fmt yuv420p -movflags +faststart"

make() { # name, ffmpeg args...
  name="$1"; shift
  if [ -s "$DIR/$name" ]; then return 0; fi
  echo "fixture: $name"
  # shellcheck disable=SC2086
  "$FFMPEG" -hide_banner -loglevel error -y "$@" "$DIR/$name.tmp.mp4"
  mv "$DIR/$name.tmp.mp4" "$DIR/$name"
}

# 1080x1920 10 s, hard cut at 4 s (testsrc2 -> negated testsrc2), with an audio track (output must drop it)
make portrait_cut.mp4 -f lavfi -i testsrc2=s=1080x1920:r=30:d=4 -f lavfi -i "testsrc2=s=1080x1920:r=30:d=6,negate" \
  -f lavfi -i sine=f=440:d=10 -filter_complex "[0:v][1:v]concat=n=2:v=1:a=0[v]" -map "[v]" -map 2:a $ENC -c:a aac -shortest
# dark: near-black moving footage
make dark.mp4 -f lavfi -i "testsrc2=s=720x1280:r=30:d=6,format=rgb24,colorchannelmixer=rr=0.12:gg=0.12:bb=0.12" $ENC
# landscape content letterboxed into a portrait frame (black bars top and bottom)
make letterbox.mp4 -f lavfi -i "testsrc2=s=1080x608:r=30:d=6,pad=1080:1920:0:656:black" $ENC
# plain landscape 1280x720
make landscape.mp4 -f lavfi -i testsrc2=s=1280x720:r=30:d=6 $ENC
# 3 s fade-in from black
make fade_in.mp4 -f lavfi -i "testsrc2=s=1080x1920:r=30:d=8,fade=t=in:st=0:d=3" $ENC
# single static image (colour bars) for 6 s
make static.mp4 -f lavfi -i smptehdbars=s=1080x1920:r=30:d=6 $ENC
# below-spec 640x1136
make lowres.mp4 -f lavfi -i testsrc2=s=640x1136:r=30:d=6 $ENC
# 4:5 1080x1350 at 25 fps (needs centre crop + frame-rate conversion)
make four_five_25fps.mp4 -f lavfi -i testsrc2=s=1080x1350:r=25:d=8 $ENC
# 32 s noisy 1080x1920 (hard to compress; exercises the duration cap and the bitrate ladder)
make long_noise.mp4 -f lavfi -i "testsrc2=s=1080x1920:r=30:d=32,noise=alls=12:allf=t" -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p
