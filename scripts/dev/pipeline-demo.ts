// Helper for scripts/dev/pipeline-demo.sh (offline pipeline demo).
//   pnpm exec tsx scripts/dev/pipeline-demo.ts import [handle]     -> creates hotel DEMO<time> (ig_hint handle, default hotelmi), enqueues find_account, prints its id
//   pnpm exec tsx scripts/dev/pipeline-demo.ts wait <hotelId> [s]  -> waits until no queued/running jobs and >= 1 pending clip, prints a summary
import { existsSync } from "node:fs";
import { resolve } from "node:path";
if (existsSync(resolve(".env"))) process.loadEnvFile(resolve(".env"));
const { createServiceClient } = await import("../../packages/shared/src/jobs/index");
const { enqueueArgs } = await import("../../packages/shared/src/schemas/jobs");
const { createLogger } = await import("../../packages/shared/src/logger");

const log = createLogger("pipeline-demo");
const db = createServiceClient();
const [cmd, arg, arg2] = process.argv.slice(2);

async function importHotel(handle: string) {
  const portalId = `DEMO${Date.now().toString(36).toUpperCase()}`;
  const { data, error } = await db
    .from("hotels")
    .insert({ portal_id: portalId, name: `Demo ${handle}`, city: "Demo City", country: "Demo", ig_hint: handle, status: "finding" })
    .select("id")
    .single();
  if (error) throw error;
  const q = await db.rpc("enqueue_job", enqueueArgs({ type: "find_account", payload: { hotelId: data.id } }) as never);
  if (q.error) throw q.error;
  log.info({ hotelId: data.id, portalId, handle }, "demo hotel imported, find_account enqueued");
  process.stdout.write(`${data.id}\n`);
}

async function wait(hotelId: string, timeoutS: number) {
  const t0 = Date.now();
  for (;;) {
    const { count: active } = await db.from("jobs").select("id", { count: "exact", head: true }).eq("hotel_id", hotelId).in("status", ["queued", "running"]);
    const { data: failed } = await db.from("jobs").select("type,error").eq("hotel_id", hotelId).eq("status", "failed");
    const { data: h } = await db.from("hotel_summary").select("*").eq("id", hotelId).single();
    if (failed?.length) throw new Error(`failed jobs: ${JSON.stringify(failed)}`);
    const terminal = ["skipped", "not_found", "no_usable_clips", "exported"].includes(h?.status ?? "");
    if (active === 0 && ((h?.clips_pending ?? 0) > 0 || terminal)) break;
    if (Date.now() - t0 > timeoutS * 1000) throw new Error(`timeout after ${timeoutS}s (active jobs ${active}, status ${h?.status})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  const elapsedS = Math.round((Date.now() - t0) / 1000);
  const { data: h } = await db.from("hotel_summary").select("*").eq("id", hotelId).single();
  const { data: clips } = await db.from("clips_current").select("category,slot,version,qc_status,duration_s,size_bytes,crf").eq("hotel_id", hotelId).order("category").order("slot");
  const { data: jobs } = await db.from("jobs").select("type,status").eq("hotel_id", hotelId);
  const perType: Record<string, number> = {};
  for (const j of jobs ?? []) perType[j.type] = (perType[j.type] ?? 0) + 1;
  const lines = [
    `hotel ${h!.portal_id} (@${h!.ig_handle}) status=${h!.status} verdict=${h!.verdict} coverage=${h!.coverage}`,
    `clips: ${h!.clips_pending} pending / ${h!.clips_approved} approved / ${h!.slots_target} slots; llm calls ${h!.llm_calls}, cost $${h!.cost_usd}`,
    `jobs done: ${Object.entries(perType).map(([t, n]) => `${t} ${n}`).join(", ")}`,
    ...(clips ?? []).map((c) => `  ${h!.portal_id}_${c.category}_${c.slot} v${c.version} ${c.qc_status} ${c.duration_s}s ${Math.round((c.size_bytes ?? 0) / 1024)}KB crf${c.crf}`),
    `waited ${elapsedS}s`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

if (cmd === "import") await importHotel(arg ?? "hotelmi");
else if (cmd === "wait" && arg) await wait(arg, Number(arg2 ?? 300));
else {
  log.error("usage: pipeline-demo.ts import [handle] | wait <hotelId> [timeoutS]");
  process.exit(2);
}
