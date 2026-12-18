import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALLOWED, CATEGORIES, FFMPEG_ARGS, GO_THRESHOLD, HARD_REJECTS, OUTPUT_SPEC, TOTAL_QUOTA, TRIM, clipFileName, storagePath,
} from "../src/rules";

const rulesJson = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../data/rules.json"), "utf8"),
);

describe("rules.ts mirrors data/rules.json", () => {
  it("quota in priority order", () => {
    expect(CATEGORIES.map((c) => [c.name, c.quota])).toEqual(rulesJson.quota);
    expect(TOTAL_QUOTA).toBe(10);
  });
  it("thresholds, rejects, allowed, output, trim", () => {
    expect(GO_THRESHOLD).toBe(rulesJson.go_threshold_usable_clips);
    expect(HARD_REJECTS.map((r) => r.label)).toEqual(rulesJson.hard_rejects);
    expect([...ALLOWED]).toEqual(rulesJson.allowed);
    const { aspect, minRes, maxSeconds, maxMb, audio, name } = OUTPUT_SPEC;
    expect({ aspect, min_res: minRes, max_seconds: maxSeconds, max_mb: maxMb, audio, name }).toEqual(rulesJson.output);
    expect({ straight_cuts_only: TRIM.straightCutsOnly, max_cuts: TRIM.maxCuts }).toEqual(rulesJson.trim);
  });
  it("ffmpeg args match CONTEXT spec", () => {
    expect(FFMPEG_ARGS.join(" ")).toContain(
      "-preset veryfast -crf 22 -maxrate 4000k -bufsize 8000k -pix_fmt yuv420p -movflags +faststart -r 30",
    );
    expect(FFMPEG_ARGS).toContain("-an");
  });
  it("file names", () => {
    expect(clipFileName("H007", "Views", 2)).toBe("H007_Views_2.mp4");
    expect(() => clipFileName("H 7", "Views", 1)).toThrow();
    expect(storagePath.clip("H007", "FnB", 1, 3)).toBe("H007/H007_FnB_1_v3.mp4");
  });
});
