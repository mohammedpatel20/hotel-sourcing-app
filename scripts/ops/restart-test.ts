// P4.2b restart-safety test: kill -9 the worker mid inspect_and_cut / the ig-runner mid download_reel, restart, verify
// the stale job is requeued (heartbeat timeout) and finishes with no duplicate clips/reels. Needs local Supabase + ffmpeg.
//   pnpm exec tsx scripts/ops/restart-test.ts [worker|ig-runner|both]
// Starts only its own processes (scoped with JOB_HOTEL_IDS, fixture IG, replay LLM, local export). Removes its test hotels.
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
if (existsSync(resolve(".env"))) process.loadEnvFile(resolve(".env"));
const { createServiceClient } = await import("../../packages/shared/src/jobs/index");
const { enqueueArgs } = await import("../../packages/shared/src/schemas/jobs");

const db = createServiceClient();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const ts = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
const say = (m: string) => console.log(`${ts()} ${m}`);
mkdirSync("logs", { recursive: true });
const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);

function start(kind: "worker" | "ig-runner", hotelId: string, id: string): ChildProcess {
  const env = { ...process.env, IG_SOURCE: "fixture", LLM_MODE: "replay", LLM_RECORD: "0", EXPORT_TARGET: "local", LOG_PRETTY: "0", LOG_LEVEL: "info",
    WORKER_POLL_MS: "500", JOB_HOTEL_IDS: hotelId, IG_RUNNER_ID: id, IG_MIN_DELAY_MS: "100", IG_MAX_DELAY_MS: "200" };
  const p = spawn("node", ["--import", "tsx", `apps/${kind}/src/main.ts`], { env, stdio: ["ignore", "pipe", "pipe"] });
  const out = createWriteStream(`logs/restart-${kind}-${stamp}.log`, { flags: "a" });
  p.stdout!.pipe(out); p.stderr!.pipe(out);
  say(`started ${kind} pid ${p.pid}`);
  return p;
}

async function newHotel(): Promise<{ id: string; portalId: string }> {
  const portalId = `RST${Date.now().toString(36).toUpperCase()}`;
  const { data, error } = await db.from("hotels").insert({ portal_id: portalId, name: `Restart test`, city: "X", country: "X", ig_hint: "hotelmi", status: "finding" }).select("id").single();
  if (error) throw error;
  const q = await db.rpc("enqueue_job", enqueueArgs({ type: "find_account", payload: { hotelId: data.id } }) as never);
  if (q.error) throw q.error;
  return { id: data.id, portalId };
}

async function waitRunning(hotelId: string, type: string, timeoutMs = 120_000) {
  const s = Date.now();
  while (Date.now() - s < timeoutMs) {
    const { data } = await db.from("jobs").select("id,locked_by,attempts").eq("hotel_id", hotelId).eq("type", type).eq("status", "running").limit(1);
    if (data?.length) return data[0]!;
    await sleep(40);
  }
  throw new Error(`no running ${type} within ${timeoutMs}ms`);
}

async function summary(hotelId: string) {
  const { data: jobs } = await db.from("jobs").select("id,type,status,attempts,error").eq("hotel_id", hotelId);
  const { data: clips } = await db.from("clips").select("reel_id,category,slot,version").eq("hotel_id", hotelId);
  const { data: reels } = await db.from("reels").select("ig_code,picked,raw_path").eq("hotel_id", hotelId);
  const keyCount = new Map<string, number>();
  for (const c of clips ?? []) { const k = `${c.category}|${c.slot}|${c.version}`; keyCount.set(k, (keyCount.get(k) ?? 0) + 1); }
  const perReel = new Map<string, number>();
  for (const c of clips ?? []) perReel.set(c.reel_id, (perReel.get(c.reel_id) ?? 0) + 1);
  return {
    jobs: jobs ?? [], clips: clips?.length ?? 0, dupSlotKeys: [...keyCount.values()].filter((n) => n > 1).length,
    clipsPerReelMax: Math.max(0, ...perReel.values()), picked: (reels ?? []).filter((r) => r.picked).length, raw: (reels ?? []).filter((r) => r.raw_path).length,
  };
}

async function waitDone(hotelId: string, timeoutMs: number) {
  const s = Date.now();
  while (Date.now() - s < timeoutMs) {
    const { data: jobs } = await db.from("jobs").select("status").eq("hotel_id", hotelId);
    const { data: h } = await db.from("hotel_summary").select("status,clips_pending").eq("id", hotelId).single();
    const active = (jobs ?? []).filter((j) => j.status === "queued" || j.status === "running").length;
    if ((jobs ?? []).some((j) => j.status === "failed")) throw new Error("a job failed");
    if (active === 0 && (h?.clips_pending ?? 0) > 0) return;
    await sleep(1000);
  }
  throw new Error("timeout waiting for completion");
}

async function cleanup(hotel: { id: string; portalId: string }, runnerIds: string[]) {
  for (const bucket of ["raw", "clips", "frames"]) {
    const walk = async (prefix: string): Promise<string[]> => {
      const { data } = await db.storage.from(bucket).list(prefix, { limit: 1000 });
      const out: string[] = [];
      for (const o of data ?? []) { const p = `${prefix}/${o.name}`; if (o.id) out.push(p); else out.push(...(await walk(p))); }
      return out;
    };
    const files = await walk(hotel.portalId);
    if (files.length) await db.storage.from(bucket).remove(files);
  }
  await db.from("hotels").delete().eq("id", hotel.id);
  for (const r of runnerIds) await db.from("runners").delete().eq("id", r);
}

async function scenario(victim: "worker" | "ig-runner", killDuring: string) {
  say(`=== scenario: kill -9 ${victim} during ${killDuring}`);
  const hotel = await newHotel();
  const wid = `rst-worker-${stamp}-${victim}`, iid = `rst-ig-${stamp}-${victim}`;
  const procs: Record<string, ChildProcess> = { worker: start("worker", hotel.id, wid), "ig-runner": start("ig-runner", hotel.id, iid) };
  const res: Record<string, unknown> = { victim, killDuring };
  try {
    const run = await waitRunning(hotel.id, killDuring);
    const tKill = Date.now();
    procs[victim]!.kill("SIGKILL");
    say(`kill -9 ${victim} while ${killDuring} job ${run.id.slice(0, 8)} running (attempt ${run.attempts}, locked_by ${run.locked_by})`);
    await sleep(500);
    const { data: still } = await db.from("jobs").select("status,attempts").eq("id", run.id).single();
    say(`job right after kill: status=${still?.status} attempts=${still?.attempts} (orphaned running lease)`);
    const tRestart = Date.now();
    procs[victim] = start(victim, hotel.id, victim === "worker" ? wid : iid);
    // wait for requeue
    let tRequeue = 0;
    while (Date.now() - tRestart < 240_000) {
      const { data } = await db.from("jobs").select("status,attempts,error").eq("id", run.id).single();
      if (data && data.status !== "running" || (data && data.attempts > Number(run.attempts))) { tRequeue = Date.now(); say(`job requeued/reclaimed: status=${data.status} attempts=${data.attempts} error=${data.error}`); break; }
      await sleep(1000);
    }
    if (!tRequeue) throw new Error("job never requeued");
    await waitDone(hotel.id, 300_000);
    const tDone = Date.now();
    const s = await summary(hotel.id);
    const final = s.jobs.find((j) => j.id === run.id);
    Object.assign(res, {
      jobFinalStatus: final?.status, jobAttempts: final?.attempts, killToRequeueS: Math.round((tRequeue - tKill) / 1000), restartToRequeueS: Math.round((tRequeue - tRestart) / 1000),
      killToHotelDoneS: Math.round((tDone - tKill) / 1000), clips: s.clips, dupSlotKeys: s.dupSlotKeys, clipsPerReelMax: s.clipsPerReelMax, picked: s.picked, raw: s.raw,
      ok: final?.status === "done" && (final?.attempts ?? 0) >= 2 && s.dupSlotKeys === 0 && s.clipsPerReelMax <= 1 && s.clips === s.picked,
    });
  } catch (e) {
    res.ok = false; res.error = String(e);
  } finally {
    for (const p of Object.values(procs)) p.kill("SIGTERM");
    await sleep(1500);
    for (const p of Object.values(procs)) p.kill("SIGKILL");
    await cleanup(hotel, [wid, iid, `ig-runner-${iid}`]);
    say("cleaned up test hotel");
  }
  console.log(`RESULT ${JSON.stringify(res)}`);
  return res;
}

const which = process.argv[2] ?? "both";
const results = [];
if (which === "worker" || which === "both") results.push(await scenario("worker", "inspect_and_cut"));
if (which === "ig-runner" || which === "both") results.push(await scenario("ig-runner", "download_reel"));
process.exit(results.every((r) => r.ok) ? 0 : 1);
