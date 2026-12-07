// IG breaker / readiness logic (pure). Decides which job types this tab may claim and the pipeline status.
import type { BridgeErrorCode } from "@hsa/ig-bridge";
import type { JobType } from "@hsa/shared/schemas";

/** IG_CHALLENGE / IG_RATE_LIMITED pause all IG jobs of the user for 3 h (CONTEXT_WEB). */
export const BREAKER_MS = 3 * 60 * 60 * 1000;
/** IG logged out: re-check after this long (the loop also re-reads hello.igLoggedIn every poll). */
export const LOGGED_OUT_RETRY_MS = 5 * 60 * 1000;

/** Job types that drive Instagram pages (budgeted, paused by the breaker). */
export const IG_TYPES: readonly JobType[] = ["find_account", "list_reels", "download_reel"];
/** Job types that need the local folder. */
export const FOLDER_TYPES: readonly JobType[] = ["download_reel", "inspect_and_cut", "revise_clip", "export_hotel"];
export const ALL_TYPES: readonly JobType[] = ["find_account", "list_reels", "scout_reels", "download_reel", "inspect_and_cut", "revise_clip", "export_hotel"];

export function isBreakerCode(code: BridgeErrorCode): code is "IG_CHALLENGE" | "IG_RATE_LIMITED" {
  return code === "IG_CHALLENGE" || code === "IG_RATE_LIMITED";
}
export function breakerStatus(code: "IG_CHALLENGE" | "IG_RATE_LIMITED"): "challenge" | "rate_limited" {
  return code === "IG_CHALLENGE" ? "challenge" : "rate_limited";
}
/** Pause end for a breaker trip; honours a longer retryAfterS from the extension. */
export function breakerUntil(now: number, retryAfterS?: number): number {
  return now + Math.max(BREAKER_MS, (retryAfterS ?? 0) * 1000);
}

export interface Readiness {
  /** hello answered */
  extension: boolean;
  folderReady: boolean;
  /** hello.igLoggedIn (null = unknown, treated as usable) */
  igLoggedIn: boolean | null;
  /** epoch ms; max of server ig_paused_until, local breaker, budget pause */
  igPausedUntil: number;
}

export function igUsable(r: Readiness, now: number): boolean {
  return r.extension && r.igLoggedIn !== false && r.igPausedUntil <= now;
}

/** Types this tab may claim now. Nothing without the extension. */
export function claimableTypes(r: Readiness, now: number): JobType[] {
  if (!r.extension) return [];
  const ig = igUsable(r, now);
  // Ticket rule: IG types need IG usable AND the folder (downloads land there; no point listing without it).
  return ALL_TYPES.filter((t) => (IG_TYPES.includes(t) ? ig && r.folderReady : r.folderReady || !FOLDER_TYPES.includes(t)));
}

export type PipelineState = "idle" | "running" | "paused-ig" | "no-extension" | "no-folder" | "error";

/** Status shown in the UI while the loop runs: the most blocking missing prerequisite first. */
export function readinessState(r: Readiness, now: number): PipelineState {
  if (!r.extension) return "no-extension";
  if (!r.folderReady) return "no-folder";
  if (!igUsable(r, now)) return "paused-ig";
  return "running";
}

/** Seconds until the next UTC midnight (daily IG budget resets with the server's date). */
export function secondsToUtcMidnight(now: number): number {
  const d = new Date(now);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - now) / 1000));
}
