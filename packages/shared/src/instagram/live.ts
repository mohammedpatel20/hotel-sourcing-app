// Live InstagramSource (ADR-001): Mo's Chrome session via instaloader (listing) and yt-dlp (download).
// execFile with argument arrays only, never a shell. Never log cookies or full stderr with headers.
import { execFile, type ExecFileOptions } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "../logger";
import { IgCode, IgHandle } from "../schemas/jobs";
import {
  IgChallengeError,
  IgError,
  IgNotFoundError,
  IgRateLimitError,
  type DownloadedReel,
  type InstagramSource,
  type ReelListing,
} from "./types";

export interface ExecResult {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
}

/** Run a binary with an argument array. Resolves with exit info (does not throw on non-zero exit). */
export function run(
  bin: string,
  args: readonly string[],
  opts: ExecFileOptions & { signal?: AbortSignal } = {},
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 64 * 1024 * 1024, encoding: "utf8", ...opts }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; signal?: NodeJS.Signals }) | null;
      if (e && typeof e.code === "string" && e.code === "ENOENT") return reject(new IgError(`${bin} not installed`, { cause: e }));
      if (e && e.name === "AbortError") {
        return resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: null, signal: "SIGTERM" });
      }
      resolve({
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        code: e ? (typeof e.code === "number" ? e.code : 1) : 0,
        signal: e?.signal ?? null,
      });
    });
  });
}

export interface VideoInfo {
  width: number;
  height: number;
  durationS: number;
}

/** ffprobe width/height/duration of the first video stream. */
export async function probeVideo(path: string): Promise<VideoInfo> {
  const r = await run("ffprobe", [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height:format=duration",
    "-of", "json", path,
  ]);
  if (r.code !== 0) throw new IgError(`ffprobe failed: ${r.stderr.trim().slice(0, 300)}`);
  const j = JSON.parse(r.stdout) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const s = j.streams?.[0];
  if (!s?.width || !s.height) throw new IgError(`no video stream in ${path}`);
  return { width: s.width, height: s.height, durationS: Number(j.format?.duration ?? 0) };
}

/** Extract the first frame of a video as JPEG (cover). */
export async function extractFirstFrame(videoPath: string, jpgPath: string): Promise<void> {
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", videoPath, "-frames:v", "1", "-q:v", "3", jpgPath]);
  if (r.code !== 0) throw new IgError(`ffmpeg cover failed: ${r.stderr.trim().slice(0, 300)}`);
}

// stderr -> typed error. Order matters: rate limit before challenge (429 pages often mention login too).
const ERROR_PATTERNS: Array<[RegExp, (msg: string) => IgError]> = [
  [/\b429\b|too many requests|please wait a few minutes|rate.?limit/i, (m) => new IgRateLimitError(m)],
  [/challenge|checkpoint|login[_ ]required|login required|not logged in|redirected to login|login error|session.*(expired|invalid)|\b401\b/i, (m) => new IgChallengeError(m)],
  [/does not exist|not found|\b404\b|isn't available|is not available|unavailable for|private profile|profile .* is private|no such (user|profile)/i, (m) => new IgNotFoundError(m)],
];

/** Strip anything cookie/session-like before an IG error message is stored or logged. */
export function sanitize(text: string): string {
  return text
    .replace(/(cookie|sessionid|csrftoken|ds_user_id|authorization)[^\n]*/gi, "$1=[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/** Map CLI stderr to IgRateLimitError | IgChallengeError | IgNotFoundError, else a generic (retryable) IgError. */
export function mapIgError(tool: string, stderr: string): IgError {
  const msg = `${tool}: ${sanitize(stderr.split("\n").filter((l) => /error|fatal|warning|\b4\d\d\b|wait|login|challenge|exist/i.test(l)).join(" ") || stderr)}`;
  for (const [re, make] of ERROR_PATTERNS) if (re.test(stderr)) return make(msg);
  return new IgError(msg);
}

type Json = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Parse one instaloader metadata JSON ({node: ...}) or a yt-dlp entry into a ReelListing. */
export function toListing(raw: Json): ReelListing | null {
  const n = (raw.node as Json | undefined) ?? raw;
  const code = str(n.shortcode) ?? str(n.code) ?? str(raw.id);
  if (!code || !IgCode.safeParse(code).success) return null;
  const captionEdges = (n.edge_media_to_caption as { edges?: Array<{ node?: { text?: string } }> } | undefined)?.edges;
  const caption =
    str(captionEdges?.[0]?.node?.text) ?? str((n.caption as Json | undefined)?.text) ?? str(n.caption) ?? str(raw.description) ?? null;
  const ts = num(n.taken_at_timestamp) ?? num(n.taken_at) ?? num(raw.timestamp);
  const candidates = (n.image_versions2 as { candidates?: Array<{ url?: string }> } | undefined)?.candidates;
  const thumbs = raw.thumbnails as Array<{ url?: string }> | undefined;
  return {
    code,
    url: `https://www.instagram.com/reel/${code}/`,
    coverUrl: str(n.display_url) ?? str(n.thumbnail_src) ?? str(candidates?.[0]?.url) ?? str(raw.thumbnail) ?? str(thumbs?.at(-1)?.url),
    caption,
    durationS: num(n.video_duration) ?? num(raw.duration),
    takenAt: ts ? new Date(ts * 1000).toISOString() : null,
  };
}

export interface LiveSourceOptions {
  log: Logger;
  browser?: string; // cookie source, default "chrome"
  timeoutMs?: number; // per CLI call, default 5 min
}

export class LiveInstagramSource implements InstagramSource {
  private readonly browser: string;
  private readonly timeoutMs: number;
  constructor(private readonly opts: LiveSourceOptions) {
    this.browser = opts.browser ?? "chrome";
    this.timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  }

  async listReels(handle: string, limit: number): Promise<ReelListing[]> {
    if (!IgHandle.safeParse(handle).success) throw new IgNotFoundError(`invalid instagram handle`);
    try {
      return await this.listWithInstaloader(handle, limit);
    } catch (err) {
      if (err instanceof IgRateLimitError || err instanceof IgChallengeError || err instanceof IgNotFoundError) throw err;
      this.opts.log.warn({ err, handle }, "instaloader listing failed, falling back to yt-dlp");
      return this.listWithYtDlp(handle, limit);
    }
  }

  /** instaloader has no --count for profiles: watch the output dir and stop it once `limit` metadata files exist. */
  private async listWithInstaloader(handle: string, limit: number): Promise<ReelListing[]> {
    const dir = await mkdtemp(join(tmpdir(), "hsa-ig-list-"));
    const ac = new AbortController();
    const t0 = performance.now();
    const countJson = async () => (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).length;
    const watcher = setInterval(() => {
      void countJson().then((n) => n >= limit && ac.abort());
    }, 500);
    try {
      const r = await run(
        "instaloader",
        [
          "--load-cookies", this.browser,
          "--quiet", "--reels", "--no-posts", "--no-profile-pic", "--no-pictures", "--no-videos",
          "--no-video-thumbnails", "--no-captions", "--no-compress-json",
          "--abort-on", "302,400,401,429",
          "--dirname-pattern", dir, "--filename-pattern", "{shortcode}",
          "--", handle,
        ],
        { signal: ac.signal, timeout: this.timeoutMs },
      );
      const stopped = ac.signal.aborted;
      if (!stopped && r.code !== 0) throw mapIgError("instaloader", r.stderr);
      if (!stopped && /error|fatal/i.test(r.stderr) && (await countJson()) === 0) throw mapIgError("instaloader", r.stderr);
      const files = (await readdir(dir)).filter((f) => f.endsWith(".json") && !f.includes(handle + "_"));
      const out: ReelListing[] = [];
      let dropped = 0;
      for (const f of files) {
        const j = JSON.parse(await readFile(join(dir, f), "utf8")) as Json;
        if ((j.node as Json | undefined)?.__typename === "GraphProfile") continue;
        const l = toListing(j);
        if (l) out.push(l);
        else dropped++;
      }
      if (dropped) this.opts.log.warn({ handle, dropped, tool: "instaloader" }, "ig listing entries dropped (missing/malformed shortcode)");
      out.sort((a, b) => (b.takenAt ?? "").localeCompare(a.takenAt ?? ""));
      this.opts.log.info({ handle, count: out.length, tool: "instaloader", durationMs: Math.round(performance.now() - t0) }, "ig listReels");
      return out.slice(0, limit);
    } finally {
      clearInterval(watcher);
      await rm(dir, { recursive: true, force: true });
    }
  }

  private async listWithYtDlp(handle: string, limit: number): Promise<ReelListing[]> {
    const t0 = performance.now();
    const r = await run(
      "yt-dlp",
      [
        "--cookies-from-browser", this.browser, "--flat-playlist", "-J", "--no-warnings",
        "--playlist-end", String(limit), `https://www.instagram.com/${handle}/reels/`,
      ],
      { timeout: this.timeoutMs },
    );
    if (r.code !== 0) throw mapIgError("yt-dlp", r.stderr);
    const j = JSON.parse(r.stdout) as { entries?: Json[] };
    const all = (j.entries ?? []).map(toListing);
    const out = all.filter((x): x is ReelListing => !!x).slice(0, limit);
    const dropped = all.length - all.filter(Boolean).length;
    if (dropped) this.opts.log.warn({ handle, dropped, tool: "yt-dlp" }, "ig listing entries dropped (missing/malformed shortcode)");
    this.opts.log.info({ handle, count: out.length, tool: "yt-dlp", durationMs: Math.round(performance.now() - t0) }, "ig listReels");
    return out;
  }

  async downloadReel(code: string, destPath: string): Promise<DownloadedReel> {
    if (!IgCode.safeParse(code).success) throw new IgNotFoundError(`invalid instagram reel code`);
    const t0 = performance.now();
    const r = await run(
      "yt-dlp",
      [
        "--cookies-from-browser", this.browser, "--no-warnings", "--no-playlist", "--no-part",
        "-f", "best[ext=mp4]/best", "--force-overwrites", "-o", destPath,
        `https://www.instagram.com/reel/${code}/`,
      ],
      { timeout: this.timeoutMs },
    );
    if (r.code !== 0) throw mapIgError("yt-dlp", r.stderr);
    const s = await stat(destPath).catch(() => null);
    if (!s?.size) throw new IgError(`yt-dlp produced no file for ${code}`);
    const info = await probeVideo(destPath);
    this.opts.log.info({ code, bytes: s.size, ...info, durationMs: Math.round(performance.now() - t0) }, "ig downloadReel");
    return { path: destPath, ...info };
  }
}
