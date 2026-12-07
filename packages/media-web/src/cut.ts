import { BufferTarget, CanvasSink, CanvasSource, Mp4OutputFormat, Output, Quality } from "mediabunny";
import type { Segment } from "@hsa/ig-bridge";
import { OUTPUT_SPEC } from "@hsa/shared/rules";
import type { CutOptions, CutResult } from "./api";
import { specCheck } from "./probe";
import { canvas2d, crop916, even, MediaError, round, withVideo, type OpenVideo } from "./util";

export const DEFAULT_MAX_BYTES = OUTPUT_SPEC.maxBytes - 64 * 1024;
export const DEFAULT_MAX_DURATION_S = 29.9;
export const DEFAULT_LADDER_KBPS = [4000, 3200, 2500, 2000, 1600];
const FPS = OUTPUT_SPEC.fps;
const POSTER_MAX_BYTES = 30 * 1024;
/** mp4 container overhead + VBR overshoot allowance when pre-skipping ladder rungs */
const SIZE_ESTIMATE_FACTOR = 1.03;

/** Clamp to the reel, drop nothing silently: invalid segments throw. Total is capped at maxDurationS (tail trimmed). */
export function normalizeSegments(segments: Segment[], durationS: number, maxDurationS: number): Segment[] {
  if (segments.length < 1 || segments.length > 3) throw new MediaError(`need 1..3 segments, got ${segments.length}`, "bad_segments");
  const out: Segment[] = [];
  let total = 0;
  for (const [i, s] of segments.entries()) {
    const startS = Math.max(0, s.startS);
    let endS = Math.min(s.endS, durationS);
    if (endS - startS < 1 / FPS) throw new MediaError(`segment ${i} [${s.startS}, ${s.endS}] is empty within ${round(durationS)}s`, "bad_segments");
    if (total >= maxDurationS - 1 / FPS) break;
    endS = Math.min(endS, startS + (maxDurationS - total));
    out.push({ startS, endS });
    total += endS - startS;
  }
  return out;
}

/** Source timestamps (s, file timeline) for each output frame, per segment. */
function framePlan(segs: Segment[], firstS: number, maxFrames: number): number[][] {
  let left = maxFrames;
  return segs.map((s) => {
    const n = Math.max(1, Math.min(left, Math.round((s.endS - s.startS) * FPS)));
    left -= n;
    // +1 ms so a frame starting exactly at the boundary is chosen (sink picks the last frame starting <= t)
    return Array.from({ length: n }, (_, k) => firstS + s.startS + k / FPS + 0.001);
  });
}

async function makePoster(src: OffscreenCanvas): Promise<Blob> {
  let best: Blob | null = null;
  for (const w of [360, 270, 180]) {
    const { canvas, ctx } = canvas2d(w, even((w * src.height) / src.width));
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    for (const q of [0.75, 0.6, 0.45, 0.3]) {
      best = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
      if (best.size <= POSTER_MAX_BYTES) return best;
    }
  }
  return best!;
}

async function encodeOnce(
  v: OpenVideo,
  plan: number[][],
  out: { width: number; height: number },
  kbps: number,
  wantPoster: boolean,
  onProgress?: (f: number) => void,
): Promise<{ mp4: Blob; poster: Blob | null }> {
  const { canvas, ctx } = canvas2d(out.width, out.height);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, out.width, out.height);
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const source = new CanvasSource(canvas, {
    codec: "avc",
    quality: new Quality({ bitrate: kbps * 1000, bitrateMode: "variable" }),
    keyFrameInterval: 2,
    latencyMode: "quality",
  });
  output.addVideoTrack(source, { frameRate: FPS });
  const crop = crop916(v.width, v.height);
  const sink = new CanvasSink(v.track, { crop, width: out.width, height: out.height, fit: "fill", poolSize: 3 });
  const total = plan.reduce((n, p) => n + p.length, 0);
  const posterAt = Math.floor((plan[0]?.length ?? 1) / 2);
  let poster: Blob | null = null;
  let i = 0;
  try {
    await output.start();
    for (const times of plan) {
      for await (const wc of sink.canvasesAtTimestamps(times)) {
        if (wc) ctx.drawImage(wc.canvas, 0, 0, out.width, out.height); // null (before first frame): keep last image
        if (wantPoster && i === posterAt) poster = await makePoster(canvas);
        await source.add(i / FPS, 1 / FPS);
        i++;
        if (onProgress && (i % 15 === 0 || i === total)) onProgress(i / total);
      }
    }
    await output.finalize();
  } catch (err) {
    if (output.state !== "finalized" && output.state !== "canceled") await output.cancel().catch(() => undefined);
    throw err;
  }
  if (!target.buffer) throw new Error("media-web: encoder produced no output");
  return { mp4: new Blob([target.buffer], { type: "video/mp4" }), poster };
}

/**
 * Straight cuts (1..3 segments joined in order) -> silent H.264 mp4, 30 fps, centre-cropped to 9:16 and scaled to
 * 720x1280. Sources whose 9:16 crop is below 720x1280 are encoded at their own (cropped) size, never upscaled, and
 * come back with spec.pass = false. Bitrate ladder until the file is < maxBytes.
 */
export async function cut(input: Blob, opts: CutOptions): Promise<CutResult> {
  if (typeof VideoEncoder === "undefined") throw new MediaError("WebCodecs VideoEncoder unavailable", "no_encoder");
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxDurationS = Math.min(opts.maxDurationS ?? DEFAULT_MAX_DURATION_S, OUTPUT_SPEC.maxSeconds - 1 / FPS);
  const ladder = opts.bitrateLadderKbps?.length ? opts.bitrateLadderKbps : DEFAULT_LADDER_KBPS;
  return withVideo(input, async (v) => {
    const segs = normalizeSegments(opts.segments, v.durationS, maxDurationS);
    const plan = framePlan(segs, v.firstS, Math.floor(maxDurationS * FPS));
    const frames = plan.reduce((n, p) => n + p.length, 0);
    const durationS = frames / FPS;
    const crop = crop916(v.width, v.height);
    const upscale = crop.width < OUTPUT_SPEC.minWidth || crop.height < OUTPUT_SPEC.minHeight;
    const size = upscale ? { width: crop.width, height: crop.height } : { width: OUTPUT_SPEC.minWidth, height: OUTPUT_SPEC.minHeight };

    const fits = (k: number) => ((k * 1000) / 8) * durationS * SIZE_ESTIMATE_FACTOR < maxBytes;
    const rungs = ladder.filter(fits);
    if (rungs.length === 0) rungs.push(ladder[ladder.length - 1]!);

    let result: { mp4: Blob; poster: Blob | null } | null = null;
    let poster: Blob | null = null;
    let kbps = rungs[0]!;
    for (const [r, k] of rungs.entries()) {
      kbps = k;
      const p = opts.onProgress;
      result = await encodeOnce(v, plan, size, k, poster === null, p ? (f) => p(Math.min(0.99, (r + f) / rungs.length)) : undefined);
      poster ??= result.poster;
      if (result.mp4.size < maxBytes) break;
    }
    const mp4 = result!.mp4;
    const spec = await specCheck(mp4);
    if (mp4.size >= maxBytes && !spec.failures.some((f) => f.startsWith("size"))) spec.failures.push(`size ${mp4.size} >= ${maxBytes}`);
    spec.pass = spec.failures.length === 0;
    opts.onProgress?.(1);
    return {
      mp4,
      width: size.width,
      height: size.height,
      durationS: round(durationS, 3),
      bitrateKbps: kbps,
      spec,
      posterJpeg: poster ?? new Blob([], { type: "image/jpeg" }),
    };
  });
}
