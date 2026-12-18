// CONTRACT: public API of @hsa/media-web (implemented by MEDIA, consumed by the extension's offscreen document).
// Runs in a browser context with WebCodecs (Chrome offscreen document / page / worker). No DOM UI.
import type { LocalChecks, Segment, SheetImage } from "@hsa/ig-bridge";

export interface Probe { width: number; height: number; durationS: number; fps: number | null; codec: string | null; hasAudio: boolean }

export interface CutOptions {
  segments: Segment[]; // 1..3, straight cuts, joined in order
  /** Output spec (defaults from rules): 9:16, min 720x1280 (crop/scale to 720x1280 if larger and not 9:16 exact), 30 fps, silent, H.264, < 10 MB, < 30 s */
  maxBytes?: number; // default 10 * 1024 * 1024 - 64 KB margin
  maxDurationS?: number; // default 29.9
  /** Bitrate ladder in kbps tried in order until under maxBytes. Default [4000, 3200, 2500, 2000, 1600]. */
  bitrateLadderKbps?: number[];
  onProgress?: (fraction: number) => void;
}

export interface CutResult {
  mp4: Blob; width: number; height: number; durationS: number; bitrateKbps: number;
  spec: { pass: boolean; failures: string[] };
  posterJpeg: Blob; // ~360 px wide, <= 30 KB
}

export interface MediaApi {
  probe(input: Blob): Promise<Probe>;
  /** Grab frames at given timestamps (seconds) as ImageBitmaps. */
  grabFrames(input: Blob, timesS: number[]): Promise<{ tS: number; bitmap: ImageBitmap }[]>;
  /** Contact sheet JPEG from images; tileWidth 256 (covers) or 384 (frames); grid auto; labels drawn as tile index. */
  contactSheet(tiles: { image: ImageBitmap | Blob; label: string; code?: string; tS?: number }[], tileWidth: number): Promise<SheetImage>;
  /** Deterministic checks over sampled frames (~2 fps decode, downscaled). */
  localChecks(input: Blob): Promise<LocalChecks>;
  /** Frames at 10/30/50/70/90% plus up to 4 scene-cut midpoints -> one 384 px contact sheet. */
  inspectSheet(input: Blob, checks: LocalChecks): Promise<SheetImage>;
  cut(input: Blob, opts: CutOptions): Promise<CutResult>;
  /** Validate an output mp4 against the delivery spec (rules.ts OUTPUT_SPEC). */
  specCheck(mp4: Blob): Promise<{ pass: boolean; failures: string[] }>;
  supportsH264Encode(): Promise<boolean>;
  sha256(blob: Blob): Promise<string>;
}
