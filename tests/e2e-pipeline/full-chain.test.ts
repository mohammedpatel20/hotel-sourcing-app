// P3.1 full chain against the local Supabase stack, offline modes (IG_SOURCE=fixture, LLM_MODE=replay -> synthetic, EXPORT_TARGET=local).
// Worker (cloud) and IG runner (local) handler loops run in-process (runJobLoop + AbortSignal), scoped to this run's hotels
// (claim_job p_hotel_ids), so other queued jobs on the shared dev DB are never touched.
// Hotels (portal ids T<time><rand><X>, removed afterwards with their storage objects):
//   main     ig_hint hotelmi (repo fixture, 22 reels)  -> 7 pending clips; QC approve / needs_editing (-> revise v2) /
//            reject (-> next reel -> v2) / approve rest -> export files + submission.csv row, status exported
//   skip     4-reel listing                             -> verdict skip, status skipped, nothing downloaded
//   unfilled 6-reel listing, FnB backup is landscape    -> 5 clips; approve 4, reject FnB -> backup auto-rejected inside
//            inspect_and_cut -> slot_unfilled -> export after complete_job (P3.1a), status exported with 4 files
// Run: pnpm test:pipeline (needs `supabase start`; ffmpeg on PATH). ~1-2 min.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "../../packages/shared/src/db-types";
import { createServiceClient, runJobLoop, type Db } from "../../packages/shared/src/jobs/index";
import { FixtureInstagramSource } from "../../packages/shared/src/instagram/index";
import { createLogger } from "../../packages/shared/src/logger";
import { enqueueArgs } from "../../packages/shared/src/schemas/jobs";
import { CATEGORIES, type CategorySlug } from "../../packages/shared/src/rules";
import { cloudHandlers } from "../../apps/worker/src/handlers/index";
import { syntheticScout } from "../../apps/worker/src/agents/scout";
import { makeHandlers } from "../../apps/ig-runner/src/handlers";

const ROOT = resolve(__dirname, "../..");
if (existsSync(join(ROOT, ".env"))) process.loadEnvFile(join(ROOT, ".env"));
process.env.LLM_MODE = "replay";
process.env.LLM_RECORD = "0";
process.env.EXPORT_TARGET = "local";
process.env.IG_SOURCE = "fixture";
process.env.LOG_LEVEL = process.env.PIPELINE_LOG_LEVEL ?? "error";
process.env.LOG_PRETTY = "0";

const SUPABASE_URL = process.env.SUPABASE_URL ?? "http://127.0.0.1:55321";
const run = `T${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.toUpperCase();
const log = createLogger("e2e-pipeline");

type Clip = Database["public"]["Tables"]["clips"]["Row"];
type Hotel = Database["public"]["Tables"]["hotels"]["Row"];

let tmp = "";
let db: Db;
let qcDb: Db; // authenticated admin session (QC goes through the same grants as the web app)
const ac = new AbortController();
const loops: Promise<void>[] = [];
const H = { main: "", skip: "", unfilled: "" };
const portal = (k: keyof typeof H) => `${run}${k === "main" ? "M" : k === "skip" ? "S" : "U"}`;
let landscapeCode = "";

// ---- helpers ------------------------------------------------------------------------------------------------
async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 180_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const hotel = async (id: string) => (await db.from("hotels").select("*").eq("id", id).single()).data as Hotel;
const currentClips = async (id: string) =>
  ((await db.from("clips_current").select("*").eq("hotel_id", id).order("category").order("slot")).data ?? []) as Clip[];
const activeJobs = async (ids: string[]) =>
  (await db.from("jobs").select("id", { count: "exact", head: true }).in("hotel_id", ids).in("status", ["queued", "running"])).count ?? 0;
const failedJobs = async (ids: string[]) =>
  ((await db.from("jobs").select("type,error").in("hotel_id", ids).eq("status", "failed")).data ?? []);
/** No queued/running jobs left for these hotels; any failed job fails the test immediately. */
const idle = (ids: string[]) => async () => {
  const failed = await failedJobs(ids);
  if (failed.length) throw new Error(`failed jobs: ${JSON.stringify(failed)}`);
  return (await activeJobs(ids)) === 0;
};

async function qc(clipId: string, action: "approve" | "needs_editing" | "reject", remark?: string) {
  const { data, error } = await qcDb.rpc("apply_qc_action", { p_clip_id: clipId, p_action: action, p_rating: action === "approve" ? 4 : undefined, p_remark: remark });
  if (error) throw new Error(`qc ${action}: ${error.message}`);
  return data as { enqueued_job_id: string | null };
}

/** One code per wanted category (same order), chosen so the synthetic Scout (hash of the code) returns that category. */
function codesFor(prefix: string, want: (CategorySlug | null)[]): string[] {
  const out: (string | undefined)[] = want.map(() => undefined);
  for (let i = 0; out.includes(undefined) && i < 5000; i++) {
    const code = `${prefix}${i}`;
    const cat = syntheticScout({ hotelName: "x", city: null, handle: "x", accountType: "hotel", reels: [{ tile: 1, code, caption: null, durationS: null }] }).reels[0]!.category;
    const k = want.findIndex((w, j) => w === cat && out[j] === undefined);
    if (k >= 0) out[k] = code;
  }
  if (out.includes(undefined)) throw new Error("could not find codes");
  return out as string[];
}
const scoreOf = (code: string) =>
  syntheticScout({ hotelName: "x", city: null, handle: "x", accountType: "hotel", reels: [{ tile: 1, code, caption: null, durationS: null }] }).reels[0]!.score;

const listing = (handle: string, codes: string[]) => ({
  handle,
  reels: codes.map((code, i) => ({
    code, url: `https://www.instagram.com/reel/${code}/`, coverUrl: null, caption: `e2e ${code}`, durationS: null,
    takenAt: new Date(Date.UTC(2026, 0, 1 + i)).toISOString(),
  })),
});

async function removeStorage(prefix: string) {
  for (const bucket of ["raw", "clips", "frames"]) {
    const paths: string[] = [];
    const walk = async (p: string) => {
      const { data } = await db.storage.from(bucket).list(p, { limit: 1000 });
      for (const o of data ?? []) {
        if (o.id) paths.push(`${p}/${o.name}`);
        else await walk(`${p}/${o.name}`);
      }
    };
    await walk(prefix);
    if (paths.length) await db.storage.from(bucket).remove(paths);
  }
}

// ---- setup ---------------------------------------------------------------------------------------------------
beforeAll(async () => {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.SUPABASE_ANON_KEY;
  if (!serviceKey || !anonKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY missing (.env from scripts/dev/env-from-supabase.sh)");
  db = createServiceClient(SUPABASE_URL, serviceKey);
  qcDb = createServiceClient(SUPABASE_URL, anonKey); // plain client (session kept in memory) signed in as the admin
  const { error: authErr } = await qcDb.auth.signInWithPassword({ email: "admin@local.test", password: "admin12345" });
  if (authErr) throw authErr;

  // Fixtures dir for this run: repo listings + reels (symlinked) + two designed listings.
  tmp = await mkdtemp(join(tmpdir(), "hsa-e2e-"));
  const fx = join(tmp, "fixtures");
  process.env.FIXTURES_DIR = fx;
  process.env.EXPORT_DIR = join(tmp, "exports");
  await mkdir(join(fx, "ig", "covers"), { recursive: true });
  await mkdir(join(fx, "reels"), { recursive: true });
  await writeFile(join(fx, "ig", "hotelmi.json"), await readFile(join(ROOT, "fixtures/ig/hotelmi.json")));
  for (const sub of ["reels", "ig/covers"]) {
    const src = join(ROOT, "fixtures", sub);
    if (!existsSync(src)) continue;
    for (const f of await readdir(src)) await symlink(join(src, f), join(fx, sub, f));
  }
  await writeFile(join(fx, "ig", "e2e_skip_hotel.json"), JSON.stringify(listing("e2e_skip_hotel", codesFor("SK", ["Views", "Rooms", null, null]))));
  const [v, u, r, s, f1, f2] = codesFor("UF", ["Views", "Unique", "Rooms", "Surroundings", "FnB", "FnB"]);
  const [fnbGood, fnbBackup] = scoreOf(f1!) >= scoreOf(f2!) ? [f1!, f2!] : [f2!, f1!];
  landscapeCode = fnbBackup;
  await writeFile(join(fx, "ig", "e2e_unfilled_hotel.json"), JSON.stringify(listing("e2e_unfilled_hotel", [v!, u!, r!, s!, fnbGood, fnbBackup])));
  // The FnB backup reel is landscape: inspect_and_cut rejects it without an LLM call.
  execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=8", "-an",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", join(fx, "reels", `${landscapeCode}.mp4`)]);

  // Hotels + find_account (what POST /api/hotels/import does).
  const rows = [
    { key: "main" as const, name: "E2E Hotel Mi", ig_hint: "hotelmi" },
    { key: "skip" as const, name: "E2E Skip Hotel", ig_hint: "e2e_skip_hotel" },
    { key: "unfilled" as const, name: "E2E Unfilled Hotel", ig_hint: "e2e_unfilled_hotel" },
  ];
  for (const row of rows) {
    const { data, error } = await db.from("hotels")
      .insert({ portal_id: portal(row.key), name: row.name, city: "Testville", country: "Testland", ig_hint: row.ig_hint, status: "finding" })
      .select("id").single();
    if (error) throw error;
    H[row.key] = data.id;
    const { error: qErr } = await db.rpc("enqueue_job", enqueueArgs({ type: "find_account", payload: { hotelId: data.id } }) as never);
    if (qErr) throw qErr;
  }

  const hotelIds = Object.values(H);
  const common = { supabase: db, log, pollMs: 200, handleSignals: false, signal: ac.signal, hotelIds, requeueMs: 3_600_000 };
  loops.push(runJobLoop({ ...common, runner: "cloud", workerId: `e2e-worker-${run}`, handlers: cloudHandlers }));
  loops.push(runJobLoop({
    ...common, runner: "local", workerId: `e2e-ig-${run}`,
    handlers: makeHandlers({ source: new FixtureInstagramSource(fx, log), workDir: join(tmp, "ig-work") }),
  }));
}, 120_000);

afterAll(async () => {
  ac.abort();
  await Promise.allSettled(loops);
  if (!db) return;
  if (process.env.PIPELINE_KEEP !== "1") {
    for (const k of Object.keys(H) as (keyof typeof H)[]) {
      await removeStorage(portal(k));
      if (H[k]) await db.from("hotels").delete().eq("id", H[k]);
    }
    await db.from("runners").delete().in("id", [`e2e-worker-${run}`, `e2e-ig-${run}`]);
    if (tmp) await rm(tmp, { recursive: true, force: true });
  }
  await qcDb?.auth.signOut();
}, 60_000);

// ---- tests ---------------------------------------------------------------------------------------------------
describe("full chain (fixture / replay / local export)", () => {
  it("import -> find_account -> list_reels -> scout -> download -> inspect_and_cut -> pending clips", async () => {
    await until("pipeline idle", idle(Object.values(H)));

    const main = await hotel(H.main);
    expect(main).toMatchObject({ ig_handle: "hotelmi", ig_account_type: "hotel", verdict: "go", status: "reviewing" });
    const clips = await currentClips(H.main);
    expect(clips.length).toBeGreaterThanOrEqual(5);
    expect(clips.every((c) => c.qc_status === "pending" && c.version === 1 && c.storage_path)).toBe(true);
    for (const cat of CATEGORIES) expect(clips.filter((c) => c.category === cat.slug).length).toBeLessThanOrEqual(cat.quota);
    expect(main.coverage).toBeCloseTo(clips.length / 10, 2);

    const skip = await hotel(H.skip);
    expect(skip).toMatchObject({ verdict: "skip", status: "skipped" });
    expect(await currentClips(H.skip)).toHaveLength(0);
    expect((await db.from("jobs").select("id").eq("hotel_id", H.skip).eq("type", "download_reel")).data).toHaveLength(0);

    const unfilled = await hotel(H.unfilled);
    expect(unfilled).toMatchObject({ verdict: "go", status: "reviewing", coverage: 0.5 });
    const uf = await currentClips(H.unfilled);
    expect(uf.map((c) => c.category).sort()).toEqual(["FnB", "Rooms", "Surroundings", "Unique", "Views"]);
    expect(uf.every((c) => c.qc_status === "pending")).toBe(true);

    const summary = (await qcDb.from("hotel_summary").select("*").eq("id", H.main).single()).data!;
    expect(summary).toMatchObject({ clips_total: clips.length, clips_pending: clips.length, clips_approved: 0, slots_target: 10 });
    expect(summary.cost_usd).toBe(0); // replay/synthetic calls cost nothing
    expect(((await qcDb.from("hotel_costs").select("*").eq("hotel_id", H.main).single()).data!.llm_calls)).toBeGreaterThan(clips.length);
  }, 240_000);

  it("QC: needs_editing -> revise v2, reject -> next reel v2, approve all -> export files + submission.csv", async () => {
    const clips = await currentClips(H.main);
    const reels = (await db.from("reels").select("id, scout_category, picked, discarded").eq("hotel_id", H.main)).data!;
    const hasBackup = (c: Clip) => reels.some((r) => r.scout_category === c.category && !r.picked && !r.discarded);
    const rej = clips.find(hasBackup)!;
    expect(rej, "a clip whose category has a backup reel").toBeTruthy();
    const edit = clips.find((c) => c.id !== rej.id)!;
    for (const c of clips) if (c.id !== rej.id && c.id !== edit.id) await qc(c.id, "approve");
    // idempotent repeat / conflicting action
    const first = clips.find((c) => c.id !== rej.id && c.id !== edit.id)!;
    expect((await qc(first.id, "approve")).enqueued_job_id).toBeNull();
    await expect(qc(first.id, "reject", "changed my mind")).rejects.toThrow(/already approved/);

    expect((await qc(edit.id, "needs_editing", "trim the start")).enqueued_job_id).toBeTruthy();
    expect((await qc(rej.id, "reject", "generic")).enqueued_job_id).toBeTruthy();
    await until("rework idle", idle([H.main]));

    const after = await currentClips(H.main);
    const v2edit = after.find((c) => c.category === edit.category && c.slot === edit.slot)!;
    expect(v2edit).toMatchObject({ version: 2, qc_status: "pending", reel_id: edit.reel_id });
    const v2rej = after.find((c) => c.category === rej.category && c.slot === rej.slot)!;
    expect(v2rej).toMatchObject({ version: 2, qc_status: "pending" });
    expect(v2rej.reel_id).not.toBe(rej.reel_id);
    expect((await hotel(H.main)).status).toBe("reviewing");

    await qc(v2edit.id, "approve");
    const res = await qc(v2rej.id, "approve");
    expect(res.enqueued_job_id).toBeTruthy();
    await until("main exported", async () => (await hotel(H.main)).status === "exported");

    const dir = join(process.env.EXPORT_DIR!, portal("main"));
    const files = (await readdir(dir)).sort();
    expect(files).toEqual(after.map((c) => `${portal("main")}_${c.category}_${c.slot}.mp4`).sort());
    const csv = await readFile(join(process.env.EXPORT_DIR!, "submission.csv"), "utf8");
    expect(csv.split("\n").filter((l) => l.startsWith(`${portal("main")},`))).toHaveLength(1);
    const exported = await currentClips(H.main);
    expect(exported.every((c) => c.qc_status === "approved" && c.drive_url?.startsWith("file://"))).toBe(true);
    const exportJobs = (await db.from("jobs").select("id,status").eq("hotel_id", H.main).eq("type", "export_hotel")).data!;
    expect(exportJobs).toEqual([expect.objectContaining({ status: "done" })]);
  }, 240_000);

  it("unfilled slot: replacement reel auto-rejected inside inspect_and_cut -> export after complete_job (P3.1a)", async () => {
    const clips = await currentClips(H.unfilled);
    const fnb = clips.find((c) => c.category === "FnB")!;
    for (const c of clips) if (c.id !== fnb.id) await qc(c.id, "approve");
    expect((await db.from("jobs").select("id").eq("hotel_id", H.unfilled).eq("type", "export_hotel")).data).toHaveLength(0);
    const r = await qc(fnb.id, "reject", "generic");
    expect(r.enqueued_job_id).toBeTruthy(); // download_reel for the (landscape) backup
    await until("unfilled exported", async () => (await hotel(H.unfilled)).status === "exported");

    const fnbNow = (await currentClips(H.unfilled)).find((c) => c.category === "FnB")!;
    expect(fnbNow).toMatchObject({ version: 2, qc_status: "rejected", remark: "auto: spec_landscape" });
    const unfilledEv = (await db.from("events").select("data").eq("hotel_id", H.unfilled).eq("kind", "slot_unfilled")).data!;
    expect(unfilledEv).toHaveLength(1);
    const files = await readdir(join(process.env.EXPORT_DIR!, portal("unfilled")));
    expect(files.sort()).toEqual(["Rooms_1", "Surroundings_1", "Unique_1", "Views_1"].map((s) => `${portal("unfilled")}_${s}.mp4`));
    const summary = (await qcDb.from("hotel_summary").select("*").eq("id", H.unfilled).single()).data!;
    expect(summary).toMatchObject({ status: "exported", clips_approved: 4, clips_rejected: 1, clips_pending: 0 });
  }, 240_000);
});
