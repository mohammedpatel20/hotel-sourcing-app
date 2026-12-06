// Dev helper: enqueue one job. Payload is validated with the shared zod schemas; runner/dedupe come from enqueueArgs.
//   pnpm exec tsx scripts/dev/enqueue.ts list_reels '{"portalId":"H020","handle":"hotelmi"}'
// `portalId` is resolved to hotelId. `--no-dedupe` enqueues even if the canonical dedupe key was used before.
import { resolve } from "node:path";
import { existsSync } from "node:fs";
if (existsSync(resolve(".env"))) process.loadEnvFile(resolve(".env"));
const { createServiceClient } = await import("../../packages/shared/src/jobs/index");
const { enqueueArgs, JobSpec } = await import("../../packages/shared/src/schemas/jobs");
const { createLogger } = await import("../../packages/shared/src/logger");

const log = createLogger("enqueue");
const [type, json = "{}"] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!type) {
  log.error("usage: enqueue.ts <job_type> '<payload json>' [--no-dedupe]");
  process.exit(2);
}
const db = createServiceClient();
const payload = JSON.parse(json) as Record<string, unknown>;
if (typeof payload.portalId === "string" && !payload.hotelId) {
  const { data, error } = await db.from("hotels").select("id").eq("portal_id", payload.portalId).single();
  if (error) throw error;
  payload.hotelId = data.id;
  if (type !== "export_hotel") delete payload.portalId;
}
const spec = JobSpec.parse({ type, payload });
const noDedupe = process.argv.includes("--no-dedupe");
const { data, error } = await db.rpc("enqueue_job", enqueueArgs(spec, noDedupe ? { dedupeKey: null } : {}) as never);
if (error) throw error;
const job = data as { id: string; status: string; runner: string };
log.info({ jobId: job.id, status: job.status, runner: job.runner, type }, "enqueued");
