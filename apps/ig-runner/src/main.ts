// IG runner (native Mac process, ADR-001): claims runner='local' jobs (list_reels, download_reel).
// Run: IG_SOURCE=fixture pnpm --filter @hsa/ig-runner start. Reads <repo>/.env if present.
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const envFile = resolve(repoRoot, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
// pnpm --filter runs in apps/ig-runner: resolve relative FIXTURES_DIR against the repo root.
const fx = process.env.FIXTURES_DIR ?? "fixtures";
process.env.FIXTURES_DIR = isAbsolute(fx) ? fx : resolve(repoRoot, fx);

const { createLogger } = await import("@hsa/shared/logger");
const { createServiceClient, runJobLoop } = await import("@hsa/shared/jobs");
const { createInstagramSource, IgThrottle } = await import("@hsa/shared/instagram");
const { makeHandlers } = await import("./handlers");

const log = createLogger("ig-runner"); // runJobLoop binds runner + workerId
const { kind, source } = createInstagramSource(process.env.IG_SOURCE, log);
// Separate runners row per mode so fixture runs never spend the live daily budget.
const workerId = process.env.IG_RUNNER_ID ?? `ig-runner-${hostname().split(".")[0]}${kind === "fixture" ? "-fixture" : ""}`;
const supabase = createServiceClient();
// JOB_HOTEL_IDS (comma list, optional): only claim these hotels' jobs (pipeline demo / debugging).
const hotelIds = process.env.JOB_HOTEL_IDS ? process.env.JOB_HOTEL_IDS.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
const throttle = new IgThrottle({
  supabase,
  runnerId: workerId,
  log: log.child({ runner: "local", workerId, component: "throttle" }),
  // Fixture mode: no pacing (no Instagram involved); budget is still counted on the -fixture runners row.
  ...(kind === "fixture" ? { minDelayMs: 0, maxDelayMs: 0 } : {}),
});

log.info({ igSource: kind, workerId, budget: throttle.dailyBudget, delayMs: [throttle.minDelayMs, throttle.maxDelayMs] }, "ig-runner starting");
// Publish the configured budget (IG_DAILY_BUDGET) so the dashboard shows used / budget (runners.daily_budget, migration 000006).
{
  const { error } = await supabase.from("runners").upsert({ id: workerId, kind: "local", daily_budget: throttle.dailyBudget }, { onConflict: "id" });
  if (error) log.warn({ err: error }, "runner daily_budget update failed");
}

await runJobLoop({
  runner: "local",
  workerId,
  handlers: makeHandlers({ source: throttle.wrap(source) }),
  supabase,
  log,
  beforeClaim: () => throttle.gate(),
  hotelIds,
});
process.exit(0);
