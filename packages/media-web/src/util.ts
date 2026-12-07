import { ALL_FORMATS, BlobSource, Input, type InputVideoTrack } from "mediabunny";
// Relative import: @hsa/media-web has no @hsa/shared dependency yet (see HANDOFF open issues). rules.ts is pure TS.
import { OUTPUT_SPEC } from "@hsa/shared/rules";

export class MediaError extends Error {
  constructor(message: string, readonly code: "no_video" | "bad_segments" | "no_encoder" | "decode") {
    super(`media-web: ${message}`);
    this.name = "MediaError";
  }
}

export interface OpenVideo {
  input: Input;
  track: InputVideoTrack;
  /** display size (after rotation / pixel aspect) */
  width: number;
  height: number;
  /** first video timestamp in the file (s); all API times are relative to it */
  firstS: number;
  /** video duration (s), relative to firstS */
  durationS: number;
}

/** Open a blob and its primary video track. Caller must `input.dispose()`. */
export async function openVideo(blob: Blob): Promise<OpenVideo> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new MediaError("no video track", "no_video");
    const [width, height, firstS, endS] = await Promise.all([
      track.getDisplayWidth(),
      track.getDisplayHeight(),
      track.getFirstTimestamp(),
      track.computeDuration(),
    ]);
    return { input, track, width, height, firstS, durationS: Math.max(0, endS - firstS) };
  } catch (err) {
    input.dispose();
    throw err;
  }
}

export async function withVideo<T>(blob: Blob, fn: (v: OpenVideo) => Promise<T>): Promise<T> {
  const v = await openVideo(blob);
  try {
    return await fn(v);
  } finally {
    v.input.dispose();
  }
}

export function canvas2d(width: number, height: number, readback = false) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", readback ? { willReadFrequently: true, alpha: false } : { alpha: false });
  if (!ctx) throw new Error("media-web: no 2d context");
  return { canvas, ctx };
}

export async function blobToB64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(s);
}

export const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
export const round = (n: number, dp = 2) => Math.round(n * 10 ** dp) / 10 ** dp;

export const TARGET_ASPECT = OUTPUT_SPEC.minWidth / OUTPUT_SPEC.minHeight; // 9:16

/** Centred 9:16 crop rectangle (even dimensions) of a w x h display frame. */
export function crop916(w: number, h: number): { left: number; top: number; width: number; height: number } {
  let cw: number;
  let ch: number;
  if (w / h > TARGET_ASPECT) {
    ch = h;
    cw = Math.round(h * TARGET_ASPECT);
  } else {
    cw = w;
    ch = Math.round(w / TARGET_ASPECT);
  }
  cw = even(Math.min(cw, w));
  ch = even(Math.min(ch, h));
  return { left: Math.floor((w - cw) / 2), top: Math.floor((h - ch) / 2), width: cw, height: ch };
}

/** True if a w x h source can produce a 720x1280 9:16 output without upscaling. */
export function meetsMinRes(w: number, h: number): boolean {
  const c = crop916(w, h);
  return c.width >= OUTPUT_SPEC.minWidth && c.height >= OUTPUT_SPEC.minHeight;
}
