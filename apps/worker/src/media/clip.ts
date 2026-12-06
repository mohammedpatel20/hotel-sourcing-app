import { stat } from "node:fs/promises";
import { CRF_LADDER, OUTPUT_SPEC, TRIM, ffmpegEncodeArgs } from "@hsa/shared/rules";
import type { Logger } from "@hsa/shared/logger";
import { ffmpeg, SpecError } from "./exec";
import { probe, type ProbeResult } from "./probe";

export interface Segment {
  start: number;
  end: number;
}

const TARGET_ASPECT = 9 / 16;
/** Source aspect tolerance (w/h vs 9:16). Output is scaled to exact 9:16. */
const SOURCE_ASPECT_TOL = 0.03;
const OUTPUT_ASPECT_TOL = 0.01;

/** Throws SpecError unless the source is vertical 9:16 and at least 720x1280. Landscape is a hard reject (no cropping). */
export function assertVerticalSource(info: Pick<ProbeResult, "width" | "height">): void {
  const { width, height } = info;
  if (width >= height) throw new SpecError(`source is landscape/square (${width}x${height})`, "landscape");
  const aspect = width / height;
  if (Math.abs(aspect - TARGET_ASPECT) / TARGET_ASPECT > SOURCE_ASPECT_TOL) {
    throw new SpecError(`source is not 9:16 (${width}x${height})`, "aspect");
  }
  if (width < OUTPUT_SPEC.minWidth || height < OUTPUT_SPEC.minHeight) {
    throw new SpecError(`source below ${OUTPUT_SPEC.minRes} (${width}x${height})`, "low_quality");
  }
}

/** Validate keep segments: 1..maxCuts, ascending, non-overlapping, each >= minSegmentS, within duration, total < 30 s. */
export function normalizeSegments(segments: Segment[], durationS: number): Segment[] {
  if (segments.length === 0 || segments.length > TRIM.maxCuts) {
    throw new SpecError(`need 1..${TRIM.maxCuts} segments, got ${segments.length}`, "cuts");
  }
  const out = segments.map((s) => ({ start: Math.max(0, s.start), end: Math.min(s.end, durationS) }));
  out.forEach((s, i) => {
    if (s.end - s.start < TRIM.minSegmentS - 1e-6) throw new SpecError(`segment ${i} shorter than ${TRIM.minSegmentS}s`, "cuts");
    if (i > 0 && s.start < out[i - 1]!.end) throw new SpecError("segments overlap or are not ascending", "cuts");
  });
  const total = out.reduce((n, s) => n + s.end - s.start, 0);
  if (total >= OUTPUT_SPEC.maxSeconds) throw new SpecError(`total ${total.toFixed(2)}s >= ${OUTPUT_SPEC.maxSeconds}s`, "cuts");
  return out;
}

function outputSize(srcWidth: number): { w: number; h: number } {
  return srcWidth >= 1080 ? { w: 1080, h: 1920 } : { w: 720, h: 1280 };
}

/**
 * One ffmpeg pass: straight cuts (trim + concat of up to 2 keep segments), scale to 9:16, silent H.264 at `crf`.
 * Validates source orientation and segments first.
 */
export async function trim(
  input: string,
  segments: Segment[],
  out: string,
  opts: { crf?: number; log?: Logger; info?: ProbeResult } = {},
): Promise<{ sizeBytes: number; crf: number }> {
  const info = opts.info ?? (await probe(input, opts.log));
  assertVerticalSource(info);
  const segs = normalizeSegments(segments, info.durationS);
  const { w, h } = outputSize(info.width);
  const parts = segs.map(
    (s, i) => `[0:v]trim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)},setpts=PTS-STARTPTS[s${i}]`,
  );
  const joined = segs.length > 1 ? `${segs.map((_, i) => `[s${i}]`).join("")}concat=n=${segs.length}:v=1:a=0[c]` : "[s0]null[c]";
  const filter = [...parts, joined, `[c]scale=${w}:${h}:flags=lanczos,setsar=1[v]`].join(";");
  const crf = opts.crf ?? CRF_LADDER[0];
  const t0 = performance.now();
  await ffmpeg(["-i", input, "-filter_complex", filter, "-map", "[v]", ...ffmpegEncodeArgs(crf), out], { log: opts.log, op: "trim" });
  const sizeBytes = (await stat(out)).size;
  opts.log?.info({ op: "trim", crf, sizeBytes, segments: segs, durationMs: Math.round(performance.now() - t0) }, "ffmpeg trim+encode");
  return { sizeBytes, crf };
}

export interface EncodeResult {
  path: string;
  crf: number;
  sizeBytes: number;
  durationS: number;
  width: number;
  height: number;
}

/**
 * Encode per OUTPUT_SPEC: CRF 22, then 24/26/28 until < 10 MB. `segments` omitted = whole reel (capped below 30 s).
 * Throws SpecError if the source is not vertical 9:16, or if still too large at CRF 28.
 */
export async function encode(input: string, out: string, segments?: Segment[], log?: Logger): Promise<EncodeResult> {
  const info = await probe(input, log);
  assertVerticalSource(info);
  const segs = segments ?? [{ start: 0, end: Math.min(info.durationS, OUTPUT_SPEC.maxSeconds - 0.1) }];
  for (const crf of CRF_LADDER) {
    const r = await trim(input, segs, out, { crf, log, info });
    if (r.sizeBytes < OUTPUT_SPEC.maxBytes) {
      const o = await probe(out, log);
      return { path: out, crf, sizeBytes: r.sizeBytes, durationS: o.durationS, width: o.width, height: o.height };
    }
    log?.warn({ crf, sizeBytes: r.sizeBytes }, "clip over size limit, raising CRF");
  }
  throw new SpecError(`clip still >= ${OUTPUT_SPEC.maxMb} MB at CRF ${CRF_LADDER[CRF_LADDER.length - 1]}`, "size");
}

/** Check a finished clip against OUTPUT_SPEC. */
export async function checkSpec(path: string, log?: Logger): Promise<{ ok: boolean; problems: string[]; info: ProbeResult }> {
  const info = await probe(path, log);
  const problems: string[] = [];
  if (info.codec !== OUTPUT_SPEC.codec) problems.push(`codec ${info.codec} != ${OUTPUT_SPEC.codec}`);
  if (info.hasAudio) problems.push("has audio");
  if (info.width < OUTPUT_SPEC.minWidth || info.height < OUTPUT_SPEC.minHeight) problems.push(`resolution ${info.width}x${info.height} < ${OUTPUT_SPEC.minRes}`);
  if (Math.abs(info.width / info.height - TARGET_ASPECT) / TARGET_ASPECT > OUTPUT_ASPECT_TOL) problems.push(`aspect ${info.width}x${info.height} not 9:16`);
  if (info.durationS >= OUTPUT_SPEC.maxSeconds) problems.push(`duration ${info.durationS}s >= ${OUTPUT_SPEC.maxSeconds}s`);
  if (info.sizeBytes >= OUTPUT_SPEC.maxBytes) problems.push(`size ${info.sizeBytes} >= ${OUTPUT_SPEC.maxBytes}`);
  if (info.pixFmt && info.pixFmt !== "yuv420p") problems.push(`pix_fmt ${info.pixFmt} != yuv420p`);
  return { ok: problems.length === 0, problems, info };
}
