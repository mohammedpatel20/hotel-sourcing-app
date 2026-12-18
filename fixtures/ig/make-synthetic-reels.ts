// Generate synthetic fixture reels (fixtures/reels/{code}.mp4, gitignored) + covers for every fixtures/ig/*.json listing.
// Run: pnpm exec tsx fixtures/ig/make-synthetic-reels.ts [--force]
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createLogger } from "../../packages/shared/src/logger";
import { DEFAULT_LISTING_FILE, FixtureInstagramSource, fixturesDir } from "../../packages/shared/src/instagram/fixture";

const log = createLogger("make-synthetic-reels");
const force = process.argv.includes("--force");
const dir = fixturesDir();
const src = new FixtureInstagramSource(dir);
const t0 = performance.now();
let n = 0;
for (const f of (await readdir(join(dir, "ig"))).filter((x) => x.endsWith(".json") && x !== DEFAULT_LISTING_FILE)) {
  const listing = await src.readListing(f.replace(/\.json$/, ""));
  for (const r of listing.reels) {
    if (force) {
      await rm(src.reelPath(r.code), { force: true });
      await rm(src.coverPath(r.code), { force: true });
    }
    await src.ensureReel(r.code);
    n++;
  }
  await src.listReels(listing.handle, listing.reels.length); // writes covers
  log.info({ handle: listing.handle, reels: listing.reels.length }, "fixture reels ready");
}
log.info({ reels: n, durationMs: Math.round(performance.now() - t0) }, "done");
