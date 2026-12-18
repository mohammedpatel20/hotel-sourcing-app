import { CanvasSink } from "mediabunny";
import type { LocalChecks } from "@hsa/ig-bridge";
import { LOCAL_CHECKS as T } from "@hsa/shared/rules";
import { canvas2d, even, meetsMinRes, round, withVideo } from "./util";

/** Per-sample measurements (luma 0..255). `diff` = mean |luma - previous sample luma| (null for the first sample). */
export interface Sample {
  tS: number;
  mean: number;
  diff: number | null;
  center: number;
  /** [mean, max] of the top / bottom / left / right edge bands */
  top: [number, number];
  bottom: [number, number];
  left: [number, number];
  right: [number, number];
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (xs: number[], q: number) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};

function bandStats(luma: Float32Array, w: number, x0: number, y0: number, x1: number, y1: number): [number, number] {
  let sum = 0;
  let max = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const v = luma[y * w + x]!;
      sum += v;
      if (v > max) max = v;
      n++;
    }
  }
  return [n ? sum / n : 0, max];
}

/** Measure one downscaled RGBA frame. */
export function measure(rgba: Uint8ClampedArray, w: number, h: number, prev: Float32Array | null, tS: number): { sample: Sample; luma: Float32Array } {
  const luma = new Float32Array(w * h);
  let sum = 0;
  let dsum = 0;
  for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
    const y = 0.299 * rgba[p]! + 0.587 * rgba[p + 1]! + 0.114 * rgba[p + 2]!;
    luma[i] = y;
    sum += y;
    if (prev) dsum += Math.abs(y - prev[i]!);
  }
  const bh = Math.max(1, Math.round(h * T.barBand));
  const bw = Math.max(1, Math.round(w * T.barBand));
  const sample: Sample = {
    tS,
    mean: sum / luma.length,
    diff: prev ? dsum / luma.length : null,
    center: bandStats(luma, w, Math.floor(w * 0.25), Math.floor(h * 0.3), Math.ceil(w * 0.75), Math.ceil(h * 0.7))[0],
    top: bandStats(luma, w, 0, 0, w, bh),
    bottom: bandStats(luma, w, 0, h - bh, w, h),
    left: bandStats(luma, w, 0, 0, bw, h),
    right: bandStats(luma, w, w - bw, 0, w, h),
  };
  return { sample, luma };
}

const isBlack = ([mean, max]: [number, number]) => mean < T.barMeanLuma && max < T.barMaxLuma;

/** Pure analysis of the sample series (exported for unit tests). */
export function analyze(
  samples: Sample[],
  meta: { width: number; height: number; durationS: number; fps: number | null },
): LocalChecks {
  const { width, height, durationS, fps } = meta;
  const portrait = height > width;
  const n = samples.length;
  const meanLuma = n ? samples.reduce((a, s) => a + s.mean, 0) / n : 0;
  const dark = meanLuma < T.darkMeanLuma;

  // black bars (letterbox or pillarbox) in most samples, with a non-dark centre
  const barFrames = samples.filter(
    (s) => s.center >= T.barCenterMinLuma && ((isBlack(s.top) && isBlack(s.bottom)) || (isBlack(s.left) && isBlack(s.right))),
  ).length;
  const blackBars = n > 0 && barFrames / n >= T.barFrameRatio;

  // scene cuts: a difference spike well above its neighbourhood
  const diffs = samples.map((s) => s.diff);
  const cutIdx: number[] = [];
  for (let i = 1; i < n; i++) {
    const d = diffs[i]!;
    if (d === null || d < T.cutMinDiff) continue;
    const neigh: number[] = [];
    for (let j = Math.max(1, i - T.cutWindow); j <= Math.min(n - 1, i + T.cutWindow); j++) if (j !== i) neigh.push(diffs[j]!);
    if (d >= T.cutRatio * Math.max(median(neigh), 1)) cutIdx.push(i);
  }
  const sceneCutsS: number[] = [];
  for (const i of cutIdx) {
    const t = round((samples[i - 1]!.tS + samples[i]!.tS) / 2, 2);
    if (sceneCutsS.length === 0 || t - sceneCutsS[sceneCutsS.length - 1]! > 0.5) sceneCutsS.push(t);
  }

  // static: very low motion outside cuts
  const motion = diffs.filter((d, i): d is number => d !== null && !cutIdx.includes(i));
  const staticShot = motion.length >= 2 && median(motion) < T.staticMedianDiff;
  const frozen = motion.length >= 2 && quantile(motion, 0.9) < T.staticRejectP90Diff;

  // fades: luma ramp from/to near-black at the edges
  const inner = samples.filter((s) => s.tS >= T.fadeWindowS && s.tS <= durationS - T.fadeWindowS).map((s) => s.mean);
  const plateau = median(inner.length >= 3 ? inner : samples.map((s) => s.mean));
  const fadeEdge = (series: Sample[]): number | null => {
    if (plateau < 10 || series.length < 2 || series[0]!.mean >= T.fadeLowRatio * plateau) return null;
    const lo = T.fadeLowRatio * plateau;
    const hi = T.fadeHighRatio * plateau;
    let steps = 0;
    for (let k = 1; k < series.length; k++) {
      const s = series[k]!;
      if (Math.abs(s.tS - series[0]!.tS) > T.fadeWindowS + 0.5) return null;
      if (s.mean >= hi) return steps >= T.fadeMinSteps ? s.tS : null;
      if (s.mean > lo) steps++;
    }
    return null;
  };
  const fadeIn = fadeEdge(samples);
  const fadeOut = fadeEdge([...samples].reverse());

  const hardRejects = new Set<string>();
  if (!portrait || blackBars) hardRejects.add("landscape");
  if (!meetsMinRes(width, height)) hardRejects.add("low_quality");
  if (n > 0 && meanLuma < T.darkRejectMeanLuma) hardRejects.add("dark");
  if (frozen && sceneCutsS.length === 0) hardRejects.add("static");

  return {
    width,
    height,
    durationS: round(durationS, 3),
    fps,
    portrait,
    blackBars,
    meanLuma: round(meanLuma, 1),
    dark,
    staticShot,
    fadeAtStartS: fadeIn === null ? null : round(fadeIn, 2),
    fadeAtEndS: fadeOut === null ? null : round(fadeOut, 2),
    sceneCutsS,
    hardRejects: [...hardRejects],
  };
}

/** Decode at LOCAL_CHECKS.sampleFps, downscaled to sampleWidth, and analyse. */
export async function localChecks(input: Blob): Promise<LocalChecks> {
  return withVideo(input, async (v) => {
    const stats = await v.track.computePacketStats(120);
    const fps = Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0 ? round(stats.averagePacketRate, 2) : null;
    const sw = even(T.sampleWidth);
    const sh = even((T.sampleWidth * v.height) / Math.max(1, v.width));
    const times: number[] = [];
    for (let t = 0; t < v.durationS - 0.01; t += 1 / T.sampleFps) times.push(round(t, 4));
    const sink = new CanvasSink(v.track, { width: sw, height: sh, fit: "fill", poolSize: 2 });
    const { ctx } = canvas2d(sw, sh, true);
    const samples: Sample[] = [];
    let prev: Float32Array | null = null;
    let k = 0;
    for await (const wc of sink.canvasesAtTimestamps(times.map((t) => t + v.firstS))) {
      const tS = times[k++]!;
      if (!wc) continue;
      ctx.drawImage(wc.canvas, 0, 0, sw, sh);
      const m = measure(ctx.getImageData(0, 0, sw, sh).data, sw, sh, prev, tS);
      samples.push(m.sample);
      prev = m.luma;
    }
    return analyze(samples, { width: v.width, height: v.height, durationS: v.durationS, fps });
  });
}
