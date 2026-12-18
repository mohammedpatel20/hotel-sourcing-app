import { CanvasSink } from "mediabunny";
import type { LocalChecks, SheetImage } from "@hsa/ig-bridge";
import { blobToB64, canvas2d, even, round, withVideo, type OpenVideo } from "./util";

/** Times (s, relative to the reel start) clamped into the decodable range. */
function clampTimes(v: OpenVideo, timesS: number[]): number[] {
  const last = Math.max(0, v.durationS - 0.05);
  return timesS.map((t) => Math.min(Math.max(0, t), last));
}

/** Decode frames at `timesS` (any order); returns bitmaps in the caller's order. `width` scales (keeps aspect). */
async function grabWith(v: OpenVideo, timesS: number[], width?: number): Promise<{ tS: number; bitmap: ImageBitmap }[]> {
  const clamped = clampTimes(v, timesS);
  const order = clamped.map((t, i) => ({ t, i })).sort((a, b) => a.t - b.t);
  const sink = new CanvasSink(v.track, width ? { width: even(width) } : {});
  const out: { tS: number; bitmap: ImageBitmap }[] = new Array(timesS.length);
  let k = 0;
  for await (const wc of sink.canvasesAtTimestamps(order.map((o) => o.t + v.firstS))) {
    const o = order[k++]!;
    const c = wc ?? (await sink.getCanvas(v.firstS));
    if (!c) throw new Error(`media-web: no frame at ${o.t}s`);
    out[o.i] = { tS: round(timesS[o.i]!, 3), bitmap: await createImageBitmap(c.canvas) };
  }
  return out;
}

export function grabFrames(input: Blob, timesS: number[]): Promise<{ tS: number; bitmap: ImageBitmap }[]> {
  return withVideo(input, (v) => grabWith(v, timesS));
}

const SHEET_BG = "#202020";
const GAP = 4;

/**
 * Contact sheet JPEG. Tiles are tileWidth x (tileWidth * 16/9), images contained (letterboxed) and labelled with
 * `label` in the top-left corner. Grid: up to 5 columns. SheetImage.tiles[].index is 1-based reading order.
 */
export async function contactSheet(
  tiles: { image: ImageBitmap | Blob; label: string; code?: string; tS?: number }[],
  tileWidth: number,
): Promise<SheetImage> {
  if (tiles.length === 0) throw new Error("media-web: contactSheet needs at least one tile");
  const tw = even(tileWidth);
  const th = even((tileWidth * 16) / 9);
  const cols = Math.min(5, tiles.length);
  const rows = Math.ceil(tiles.length / cols);
  const width = cols * tw + (cols + 1) * GAP;
  const height = rows * th + (rows + 1) * GAP;
  const { canvas, ctx } = canvas2d(width, height);
  ctx.fillStyle = SHEET_BG;
  ctx.fillRect(0, 0, width, height);
  const fontPx = Math.max(14, Math.round(tw / 9));
  ctx.font = `bold ${fontPx}px sans-serif`;
  ctx.textBaseline = "top";
  for (const [i, tile] of tiles.entries()) {
    const ox = GAP + (i % cols) * (tw + GAP);
    const oy = GAP + Math.floor(i / cols) * (th + GAP);
    // unreadable image -> grey tile, numbering stays aligned
    const bmp = tile.image instanceof Blob ? await createImageBitmap(tile.image).catch(() => null) : tile.image;
    if (bmp) {
      const s = Math.min(tw / bmp.width, th / bmp.height);
      const dw = bmp.width * s;
      const dh = bmp.height * s;
      ctx.drawImage(bmp, ox + (tw - dw) / 2, oy + (th - dh) / 2, dw, dh);
      if (tile.image instanceof Blob) bmp.close();
    } else {
      ctx.fillStyle = "#5a5a5a";
      ctx.fillRect(ox, oy, tw, th);
    }
    const pad = Math.round(fontPx / 4);
    const w = ctx.measureText(tile.label).width;
    ctx.fillStyle = "#000";
    ctx.fillRect(ox, oy, w + 2 * pad, fontPx + 2 * pad);
    ctx.fillStyle = "#ffe600";
    ctx.fillText(tile.label, ox + pad, oy + pad);
  }
  const jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 });
  return {
    jpegB64: await blobToB64(jpeg),
    width,
    height,
    tiles: tiles.map((t, i) => ({
      index: i + 1,
      ...(t.code !== undefined ? { code: t.code } : {}),
      ...(t.tS !== undefined ? { tS: t.tS } : {}),
    })),
  };
}

/** Frames at 10/30/50/70/90% plus up to 4 shot midpoints (between scene cuts) -> one 384 px sheet, labelled t=..s. */
export async function inspectSheet(input: Blob, checks: LocalChecks): Promise<SheetImage> {
  return withVideo(input, async (v) => {
    const dur = v.durationS;
    const base = [0.1, 0.3, 0.5, 0.7, 0.9].map((p) => round(p * dur, 1));
    const bounds = [0, ...checks.sceneCutsS.filter((c) => c > 0 && c < dur), dur];
    const shots = bounds.slice(1).map((end, i) => ({ mid: round((bounds[i]! + end) / 2, 1), len: end - bounds[i]! }));
    const extra = shots
      .filter((s) => base.every((b) => Math.abs(b - s.mid) > 0.5))
      .sort((a, b) => b.len - a.len)
      .slice(0, 4)
      .map((s) => s.mid);
    const times = [...base, ...extra].sort((a, b) => a - b);
    const frames = await grabWith(v, times, 384);
    try {
      return await contactSheet(frames.map((f) => ({ image: f.bitmap, label: `t=${f.tS.toFixed(1)}s`, tS: f.tS })), 384);
    } finally {
      frames.forEach((f) => f.bitmap.close());
    }
  });
}
