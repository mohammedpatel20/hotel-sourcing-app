import { canEncodeVideo, Quality } from "mediabunny";
import { OUTPUT_SPEC } from "@hsa/shared/rules";
import type { Probe } from "./api";
import { round, TARGET_ASPECT, withVideo, type OpenVideo } from "./util";

async function probeOpen(v: OpenVideo): Promise<Probe> {
  const [stats, codec, audio] = await Promise.all([
    v.track.computePacketStats(120),
    v.track.getCodec(),
    v.input.getAudioTracks(),
  ]);
  const fps = Number.isFinite(stats.averagePacketRate) && stats.averagePacketRate > 0 ? round(stats.averagePacketRate, 2) : null;
  return { width: v.width, height: v.height, durationS: round(v.durationS, 3), fps, codec, hasAudio: audio.length > 0 };
}

export function probe(input: Blob): Promise<Probe> {
  return withVideo(input, probeOpen);
}

/** Validate an output mp4 against OUTPUT_SPEC (codec, silent, >= 720x1280, 9:16, 30 fps, < 30 s, < 10 MB). */
export async function specCheck(mp4: Blob): Promise<{ pass: boolean; failures: string[] }> {
  const failures: string[] = [];
  let p: Probe;
  try {
    p = await probe(mp4);
  } catch (err) {
    return { pass: false, failures: [`unreadable: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (p.codec !== "avc") failures.push(`codec ${p.codec} != ${OUTPUT_SPEC.codec}`);
  if (p.hasAudio) failures.push("has audio");
  if (p.width < OUTPUT_SPEC.minWidth || p.height < OUTPUT_SPEC.minHeight) {
    failures.push(`resolution ${p.width}x${p.height} < ${OUTPUT_SPEC.minRes}`);
  }
  if (Math.abs(p.width / p.height - TARGET_ASPECT) / TARGET_ASPECT > 0.01) failures.push(`aspect ${p.width}x${p.height} not ${OUTPUT_SPEC.aspect}`);
  if (p.fps === null || Math.abs(p.fps - OUTPUT_SPEC.fps) > 0.5) failures.push(`fps ${p.fps} != ${OUTPUT_SPEC.fps}`);
  if (p.durationS >= OUTPUT_SPEC.maxSeconds) failures.push(`duration ${p.durationS}s >= ${OUTPUT_SPEC.maxSeconds}s`);
  if (mp4.size >= OUTPUT_SPEC.maxBytes) failures.push(`size ${mp4.size} >= ${OUTPUT_SPEC.maxBytes}`);
  return { pass: failures.length === 0, failures };
}

export async function supportsH264Encode(): Promise<boolean> {
  if (typeof VideoEncoder === "undefined") return false;
  return canEncodeVideo("avc", {
    width: OUTPUT_SPEC.minWidth,
    height: OUTPUT_SPEC.minHeight,
    frameRate: OUTPUT_SPEC.fps,
    quality: new Quality({ bitrate: 2_500_000 }),
  });
}

export async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
