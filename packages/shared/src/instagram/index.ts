// Import as "@hsa/shared/instagram" (Node-only: child_process, fs).
import type { Logger } from "../logger";
import { FixtureInstagramSource } from "./fixture";
import { LiveInstagramSource } from "./live";
import type { InstagramSource } from "./types";

export * from "./types";
export { FixtureInstagramSource, FixtureListing, DEFAULT_LISTING_FILE, fixturesDir, makeSyntheticReel, synthParams } from "./fixture";
export { LiveInstagramSource, mapIgError, sanitize, toListing, probeVideo, extractFirstFrame, run, type ExecResult, type VideoInfo } from "./live";
export { IgThrottle, IgBudgetExceededError, BREAKER_PAUSE_MS, type ThrottleOptions } from "./throttle";

export type IgSourceKind = "fixture" | "live";

/** IG_SOURCE (fixture | live, default fixture). */
export function createInstagramSource(kind: string | undefined, log: Logger): { kind: IgSourceKind; source: InstagramSource } {
  const k = (kind ?? "fixture") as IgSourceKind;
  if (k === "live") return { kind: k, source: new LiveInstagramSource({ log }) };
  if (k === "fixture") return { kind: k, source: new FixtureInstagramSource(undefined, log) };
  throw new Error(`IG_SOURCE must be fixture or live, got ${kind}`);
}
