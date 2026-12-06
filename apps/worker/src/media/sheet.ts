import type { Logger } from "@hsa/shared/logger";
import { ffmpeg } from "./exec";
import { probe } from "./probe";

// Contact sheets. Tiles are decoded to raw RGB with ffmpeg, labelled in JS with a tiny bitmap font and
// assembled into one JPEG. No dependency on ffmpeg's drawtext (needs freetype; missing in some builds).

/** 3x5 bitmap font; rows top to bottom, "1" = pixel on. */
const FONT: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
  ".": ["000", "000", "000", "000", "010"],
  ":": ["000", "010", "000", "010", "000"],
  "=": ["000", "111", "000", "111", "000"],
  "-": ["000", "000", "111", "000", "000"],
  t: ["010", "111", "010", "010", "011"],
  s: ["000", "011", "110", "011", "110"],
  " ": ["000", "000", "000", "000", "000"],
};

export interface RgbImage {
  width: number;
  height: number;
  data: Buffer; // rgb24, row-major
}

const LABEL_FG = [255, 230, 0] as const;
const LABEL_BG = [0, 0, 0] as const;
const SHEET_BG = [32, 32, 32] as const;
const GAP = 4;

function fillRect(img: RgbImage, x0: number, y0: number, w: number, h: number, rgb: readonly number[]) {
  for (let y = Math.max(0, y0); y < Math.min(img.height, y0 + h); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x0 + w); x++) {
      const i = (y * img.width + x) * 3;
      img.data[i] = rgb[0]!;
      img.data[i + 1] = rgb[1]!;
      img.data[i + 2] = rgb[2]!;
    }
  }
}

/** Draw a label box in the top-left corner of `img` at (x, y). Unknown chars render as blanks. */
export function drawLabel(img: RgbImage, text: string, x = 0, y = 0, scale = 3) {
  const cw = 3 * scale;
  const ch = 5 * scale;
  const pad = scale;
  const boxW = text.length * (cw + scale) + pad;
  fillRect(img, x, y, boxW + pad, ch + 2 * pad, LABEL_BG);
  [...text].forEach((c, k) => {
    const glyph = FONT[c] ?? FONT[" "]!;
    const gx = x + pad + k * (cw + scale);
    glyph.forEach((row, ry) => {
      [...row].forEach((bit, rx) => {
        if (bit === "1") fillRect(img, gx + rx * scale, y + pad + ry * scale, scale, scale, LABEL_FG);
      });
    });
  });
}

/** Lay tiles (all same size) out in a grid with labels; returns RGB image. */
export function composeGrid(tiles: RgbImage[], labels: string[], cols: number): RgbImage {
  if (tiles.length === 0) throw new Error("composeGrid: no tiles");
  const tw = tiles[0]!.width;
  const th = tiles[0]!.height;
  const c = Math.max(1, Math.min(cols, tiles.length));
  const rows = Math.ceil(tiles.length / c);
  const width = c * tw + (c + 1) * GAP;
  const height = rows * th + (rows + 1) * GAP;
  const sheet: RgbImage = { width, height, data: Buffer.alloc(width * height * 3) };
  fillRect(sheet, 0, 0, width, height, SHEET_BG);
  tiles.forEach((t, k) => {
    if (t.width !== tw || t.height !== th) throw new Error("composeGrid: tiles must be the same size");
    const ox = GAP + (k % c) * (tw + GAP);
    const oy = GAP + Math.floor(k / c) * (th + GAP);
    for (let y = 0; y < th; y++) {
      t.data.copy(sheet.data, ((oy + y) * width + ox) * 3, y * tw * 3, (y + 1) * tw * 3);
    }
    drawLabel(sheet, labels[k] ?? "", ox, oy, Math.max(3, Math.round(tw / 80)));
  });
  return sheet;
}

/** Encode an RGB image as JPEG via ffmpeg (stdin -> stdout). */
export async function encodeJpeg(img: RgbImage, log?: Logger, quality = 4): Promise<Buffer> {
  return ffmpeg(
    [
      "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${img.width}x${img.height}`, "-i", "pipe:0",
      "-frames:v", "1", "-q:v", String(quality), "-f", "mjpeg", "pipe:1",
    ],
    { input: img.data, log, op: "encode_jpeg" },
  );
}

/** Decode one image (or a video frame at `seekS`) into a fixed-size letterboxed RGB tile. */
export async function decodeTile(path: string, width: number, height: number, opts: { seekS?: number; log?: Logger } = {}): Promise<RgbImage> {
  const seek = opts.seekS !== undefined ? ["-ss", opts.seekS.toFixed(3)] : [];
  const data = await ffmpeg(
    [
      ...seek, "-i", path, "-frames:v", "1",
      "-vf", `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x202020,setsar=1`,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ],
    { log: opts.log, op: "decode_tile" },
  );
  if (data.length !== width * height * 3) throw new Error(`decodeTile: no frame from ${path}${opts.seekS !== undefined ? ` at ${opts.seekS}s` : ""}`);
  return { width, height, data };
}

function blankTile(width: number, height: number): RgbImage {
  const img = { width, height, data: Buffer.alloc(width * height * 3) };
  fillRect(img, 0, 0, width, height, [90, 90, 90]);
  return img;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * One JPEG contact sheet of cover images, tiles labelled 1..n in reading order (9:16 tiles).
 * Unreadable images become grey tiles (still numbered) so tile numbers stay aligned with the input order.
 */
export async function coverGrid(images: string[], cols: number, tileWidth = 256, log?: Logger): Promise<Buffer> {
  const tw = even(tileWidth);
  const th = even((tileWidth * 16) / 9);
  const tiles = await Promise.all(
    images.map((p) =>
      decodeTile(p, tw, th, { log }).catch((err: unknown) => {
        log?.warn({ err, path: p }, "cover unreadable, using blank tile");
        return blankTile(tw, th);
      }),
    ),
  );
  return encodeJpeg(composeGrid(tiles, images.map((_, i) => String(i + 1)), cols), log);
}

export interface FrameSheet {
  sheet: Buffer;
  /** timestamp (s) of each tile, in order; also burned on the tile as `t=..` */
  timesS: number[];
  durationS: number;
  width: number;
  height: number;
}

/**
 * Sample frames at percentages of the duration into one labelled contact sheet (timestamp burned per tile).
 * Tile size: `width` x 16/9 * width (vertical reels).
 */
export async function sampleFrames(
  path: string,
  pcts: number[] = [10, 30, 50, 70, 90],
  width = 384,
  opts: { cols?: number; log?: Logger } = {},
): Promise<FrameSheet> {
  const info = await probe(path, opts.log);
  const tw = even(width);
  const th = even((width * 16) / 9);
  const timesS = pcts.map((p) => Math.round(Math.min(Math.max(0, (p / 100) * info.durationS), Math.max(0, info.durationS - 0.1)) * 10) / 10);
  const tiles: RgbImage[] = [];
  for (const t of timesS) {
    // Seeking near the very end can yield no frame; step back a little.
    let tile: RgbImage | undefined;
    for (const back of [0, 0.3, 1]) {
      try {
        tile = await decodeTile(path, tw, th, { seekS: Math.max(0, t - back), log: opts.log });
        break;
      } catch (err) {
        if (back === 1) throw err;
      }
    }
    tiles.push(tile!);
  }
  const cols = opts.cols ?? Math.min(tiles.length, 5);
  const sheet = await encodeJpeg(composeGrid(tiles, timesS.map((t) => `t=${t.toFixed(1)}`), cols), opts.log);
  return { sheet, timesS, durationS: info.durationS, width: info.width, height: info.height };
}
