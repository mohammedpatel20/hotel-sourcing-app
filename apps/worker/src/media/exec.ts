import { execFile } from "node:child_process";
import type { Logger } from "@hsa/shared/logger";
import { FatalError } from "@hsa/shared/jobs";

// ffmpeg/ffprobe runner. Always argument arrays via execFile (never a shell string).

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

/** Source/output violates the clip spec (e.g. landscape). Not retryable. */
export class SpecError extends FatalError {
  constructor(
    message: string,
    readonly code: "landscape" | "low_quality" | "aspect" | "cuts" | "size",
  ) {
    super(message);
    this.name = "SpecError";
  }
}

export interface RunOpts {
  input?: Buffer;
  log?: Logger;
  /** label for the debug log line */
  op?: string;
  timeoutMs?: number;
}

export function run(bin: string, args: string[], opts: RunOpts = {}): Promise<Buffer> {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      { encoding: "buffer", maxBuffer: 512 * 1024 * 1024, timeout: opts.timeoutMs ?? 300_000 },
      (err, stdout, stderr) => {
        const durationMs = Math.round(performance.now() - t0);
        if (err) {
          const tail = stderr.toString("utf8").trim().split("\n").slice(-5).join(" | ");
          opts.log?.error({ op: opts.op ?? bin, durationMs, stderr: tail }, `${bin} failed`);
          reject(new Error(`${bin} ${opts.op ?? ""} failed: ${tail || err.message}`, { cause: err }));
          return;
        }
        opts.log?.debug({ op: opts.op ?? bin, durationMs }, `${bin} done`);
        resolve(stdout);
      },
    );
    if (opts.input) {
      child.stdin?.on("error", () => {}); // EPIPE when ffmpeg exits early; reported via callback
      child.stdin?.end(opts.input);
    }
  });
}

export const ffmpeg = (args: string[], opts?: RunOpts) => run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], opts);
export const ffprobe = (args: string[], opts?: RunOpts) => run(FFPROBE, ["-v", "error", ...args], opts);
