// Fixture InstagramSource (dev/tests, IG_SOURCE=fixture). Listings: fixtures/ig/{handle}.json.
// Unknown handles fall back to fixtures/ig/default-listing.json (offline synthetic Finder invents handles; P3.1b).
// Videos: fixtures/reels/{code}.mp4; if missing, a synthetic vertical clip is generated with ffmpeg so offline runs work.
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import type { Logger } from "../logger";
import { IgCode, IgHandle } from "../schemas/jobs";
import { extractFirstFrame, probeVideo, run } from "./live";
import { IgError, IgNotFoundError, type DownloadedReel, type InstagramSource, type ReelListing } from "./types";

export const FixtureListing = z.object({
  handle: z.string().min(1),
  portalId: z.string().optional(),
  reels: z.array(
    z.object({
      code: IgCode,
      url: z.url(),
      coverUrl: z.string().nullable(),
      caption: z.string().nullable(),
      durationS: z.number().nullable(),
      takenAt: z.string().nullable(),
    }),
  ),
});
export type FixtureListing = z.infer<typeof FixtureListing>;

export function fixturesDir(): string {
  return resolve(process.env.FIXTURES_DIR ?? "./fixtures");
}

/** Deterministic 6-12 s duration and colour per code. */
export function synthParams(code: string): { durationS: number; color: string } {
  const h = createHash("sha1").update(code).digest();
  const colors = ["0x2E86AB", "0xF6AE2D", "0x33A1FD", "0x86BBD8", "0xF26419", "0x758E4F", "0xC5D86D", "0xEE6352"];
  return { durationS: 6 + (h[0]! % 7), color: colors[h[1]! % colors.length]! };
}

/** Generate a silent synthetic 720x1280 30 fps H.264 clip (testsrc2 + a coloured box). */
export async function makeSyntheticReel(code: string, outPath: string, durationS?: number): Promise<void> {
  const p = synthParams(code);
  const d = durationS ?? p.durationS;
  await mkdir(dirname(outPath), { recursive: true });
  const r = await run("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", `testsrc2=size=720x1280:rate=30:duration=${d}`,
    "-vf", `drawbox=x=60:y=420:w=600:h=440:color=${p.color}@0.85:t=fill,format=yuv420p`,
    "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-movflags", "+faststart",
    outPath,
  ]);
  if (r.code !== 0) throw new IgError(`ffmpeg synth failed for ${code}: ${r.stderr.trim().slice(0, 300)}`);
}

const exists = async (p: string) => !!(await stat(p).catch(() => null))?.size;

/** Listing used for handles without their own fixture file ("-" cannot occur in a handle, so no collision). */
export const DEFAULT_LISTING_FILE = "default-listing.json";

export class FixtureInstagramSource implements InstagramSource {
  constructor(
    private readonly dir: string = fixturesDir(),
    private readonly log?: Logger,
  ) {}

  reelPath(code: string): string {
    IgCode.parse(code);
    return join(this.dir, "reels", `${code}.mp4`);
  }

  coverPath(code: string): string {
    return join(this.dir, "ig", "covers", `${code}.jpg`);
  }

  async readListing(handle: string): Promise<FixtureListing> {
    handle = handle.replace(/^@/, "");
    if (!IgHandle.safeParse(handle).success) throw new IgNotFoundError("fixture: invalid handle");
    const file = join(this.dir, "ig", `${handle}.json`);
    let raw = await readFile(file, "utf8").catch(() => null);
    if (raw === null) {
      raw = await readFile(join(this.dir, "ig", DEFAULT_LISTING_FILE), "utf8").catch(() => null);
      if (raw === null) throw new IgNotFoundError(`fixture: no listing for @${handle}`);
      this.log?.info({ handle, fallback: DEFAULT_LISTING_FILE }, "fixture: no listing for handle, using default listing");
    }
    return FixtureListing.parse(JSON.parse(raw));
  }

  /** Make sure fixtures/reels/{code}.mp4 exists (synthesize if missing). */
  async ensureReel(code: string): Promise<string> {
    const p = this.reelPath(code);
    if (!(await exists(p))) await makeSyntheticReel(code, p);
    return p;
  }

  /**
   * Newest first. coverUrl: the listing's value if set, else a file:// URL of the mp4's first frame
   * (generated on demand under fixtures/ig/covers/, gitignored).
   */
  async listReels(handle: string, limit: number): Promise<ReelListing[]> {
    const listing = await this.readListing(handle);
    const reels = [...listing.reels].sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? "")).slice(0, limit);
    const out: ReelListing[] = [];
    for (const r of reels) {
      let coverUrl = r.coverUrl;
      if (!coverUrl) {
        const cover = this.coverPath(r.code);
        if (!(await exists(cover))) {
          await mkdir(dirname(cover), { recursive: true });
          await extractFirstFrame(await this.ensureReel(r.code), cover);
        }
        coverUrl = pathToFileURL(cover).href;
      }
      out.push({ ...r, coverUrl });
    }
    return out;
  }

  async downloadReel(code: string, destPath: string): Promise<DownloadedReel> {
    const src = await this.ensureReel(code);
    await mkdir(dirname(destPath), { recursive: true });
    await copyFile(src, destPath);
    const info = await probeVideo(destPath);
    return { path: destPath, ...info };
  }
}
