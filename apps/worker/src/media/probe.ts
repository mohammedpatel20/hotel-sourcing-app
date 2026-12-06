import { stat } from "node:fs/promises";
import type { Logger } from "@hsa/shared/logger";
import { ffprobe } from "./exec";

export interface ProbeResult {
  durationS: number;
  /** display width/height (rotation applied) */
  width: number;
  height: number;
  codec: string | null;
  pixFmt: string | null;
  fps: number | null;
  hasAudio: boolean;
  sizeBytes: number;
}

interface FfprobeJson {
  format?: { duration?: string; size?: string };
  streams?: Array<{
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
    avg_frame_rate?: string;
    duration?: string;
    tags?: Record<string, string>;
    side_data_list?: Array<{ rotation?: number }>;
  }>;
}

function parseRate(r: string | undefined): number | null {
  if (!r) return null;
  const [n, d] = r.split("/").map(Number);
  if (!n || !d) return null;
  return Math.round((n / d) * 100) / 100;
}

export async function probe(path: string, log?: Logger): Promise<ProbeResult> {
  const out = await ffprobe(["-print_format", "json", "-show_format", "-show_streams", path], { log, op: "probe" });
  const j = JSON.parse(out.toString("utf8")) as FfprobeJson;
  const v = j.streams?.find((s) => s.codec_type === "video");
  if (!v || !v.width || !v.height) throw new Error(`no video stream in ${path}`);
  const rotation = Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? v.tags?.rotate ?? 0);
  const swap = Math.abs(rotation) % 180 === 90;
  const durationS = Number(j.format?.duration ?? v.duration ?? 0);
  const sizeBytes = Number(j.format?.size ?? (await stat(path)).size);
  return {
    durationS: Math.round(durationS * 1000) / 1000,
    width: swap ? v.height : v.width,
    height: swap ? v.width : v.height,
    codec: v.codec_name ?? null,
    pixFmt: v.pix_fmt ?? null,
    fps: parseRate(v.avg_frame_rate),
    hasAudio: Boolean(j.streams?.some((s) => s.codec_type === "audio")),
    sizeBytes,
  };
}
