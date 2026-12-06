import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { REPO_ROOT } from "./agents/llm";

// Load repo-root .env when present (Docker passes env via compose instead). Must run before modules read env.
const envFile = join(REPO_ROOT, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { createLogger } = await import("@hsa/shared/logger");
const { runJobLoop } = await import("@hsa/shared/jobs");
const { createServiceClient } = await import("@hsa/shared/jobs");
const { cloudHandlers } = await import("./handlers/index");

// JOB_HOTEL_IDS (comma list, optional): only claim these hotels' jobs (pipeline demo / debugging).
const hotelIds = process.env.JOB_HOTEL_IDS ? process.env.JOB_HOTEL_IDS.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
const workerId = `worker-${hostname()}-${process.pid}`;
const log = createLogger("worker", { runner: "cloud", workerId });
log.info(
  { llmMode: process.env.LLM_MODE ?? "replay", llmRecord: process.env.LLM_RECORD === "1", exportTarget: process.env.EXPORT_TARGET ?? "local", handlers: Object.keys(cloudHandlers), hotelIds },
  "worker starting",
);

try {
  await runJobLoop({ runner: "cloud", workerId, handlers: cloudHandlers, supabase: createServiceClient(), log, hotelIds });
  log.info("worker stopped");
} catch (err) {
  log.error({ err }, "worker crashed");
  process.exitCode = 1;
}
