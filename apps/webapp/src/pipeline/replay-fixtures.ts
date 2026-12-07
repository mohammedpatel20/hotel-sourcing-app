// Vite-only: bundles fixtures/llm/{agent}/{key}.json (same layout/keys as the MVP worker) for VITE_LLM_MODE=replay.
// Kept out of llm.ts so unit tests never depend on import.meta.glob.
import type { ReplayFixture } from "./llm";

const files = import.meta.glob<ReplayFixture>("../../../../fixtures/llm/*/*.json", { eager: true, import: "default" });

export function loadReplayFixtures(): Map<string, ReplayFixture> {
  const map = new Map<string, ReplayFixture>();
  for (const [path, fx] of Object.entries(files)) {
    const m = /\/llm\/([^/]+)\/([^/]+)\.json$/.exec(path);
    if (m) map.set(`${m[1]}/${m[2]}`, fx);
  }
  return map;
}
