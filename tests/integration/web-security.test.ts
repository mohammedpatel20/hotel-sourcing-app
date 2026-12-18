// Web SEC-FIX (migration 20261207000010, docs/web/reviews/wave1-review.md): C1 trust bypass, H1 dedupe squatting,
// M1 storage, L1-L6. Local Supabase stack required; uses temporary users and hotels (removed in afterAll).
import { spawnSync } from "node:child_process";
import { createClient, type SupabaseClient } from "../../packages/shared/node_modules/@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANON_KEY, SERVICE_KEY, SUPABASE_URL } from "./helpers";

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const svc = createClient(SUPABASE_URL, SERVICE_KEY, opts);
const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DB_CONTAINER = process.env.HSA_DB_CONTAINER ?? "supabase_db_hotel-sourcing-app";

type U = { id: string; db: SupabaseClient; token: string };
const tempUsers: string[] = [];
async function tempUser(name: string, role: "sourcer" | "reviewer" | null): Promise<U> {
  const email = `websec-${name}-${tag}@local.test`;
  const { data, error } = await svc.auth.admin.createUser({ email, password: "localdev123", email_confirm: true });
  if (error) throw error;
  tempUsers.push(data.user.id);
  if (role) {
    const up = await svc.from("profiles").update({ role, active: true }).eq("user_id", data.user.id);
    if (up.error) throw up.error;
  }
  const db = createClient(SUPABASE_URL, ANON_KEY, opts);
  const s = await db.auth.signInWithPassword({ email, password: "localdev123" });
  if (s.error) throw s.error;
  return { id: data.user.id, db, token: s.data.session!.access_token };
}
async function signInAdmin(): Promise<SupabaseClient> {
  for (const password of ["localdev123", "admin12345"]) {
    const c = createClient(SUPABASE_URL, ANON_KEY, opts);
    if (!(await c.auth.signInWithPassword({ email: "admin@local.test", password })).error) return c;
  }
  throw new Error("admin sign-in failed (run scripts/dev/web-seed.ts)");
}

/** Runs SQL in the local DB container as postgres (psql, ON_ERROR_STOP). null when docker/psql is unavailable. */
function psql(sql: string): { ok: boolean; out: string } | null {
  const r = spawnSync("docker", ["exec", "-i", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-At", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8", timeout: 20_000 });
  if (r.error || (r.status !== 0 && /No such container|Cannot connect|not found/i.test(r.stderr ?? ""))) return null;
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let admin: SupabaseClient;
let A: U, B: U, R: U, X: U;
const workerA = crypto.randomUUID();
let hotelA = "", hotelB = "", reelB = "", clipB = "", jobA = "";

beforeAll(async () => {
  admin = await signInAdmin();
  A = await tempUser("a", "sourcer");
  B = await tempUser("b", "sourcer");
  R = await tempUser("r", "reviewer");
  X = await tempUser("x", null); // inactive
  expect((await A.db.rpc("web_worker_heartbeat", { p_worker: workerA, p_browser: "test" })).error).toBeNull();
  const ia = await A.db.rpc("web_import_hotels", { p_rows: [{ portalId: `SA${tag}`, name: "Sec A" }] });
  expect(ia.error).toBeNull();
  hotelA = (ia.data as { hotelIds: string[] }).hotelIds[0]!;
  const ib = await B.db.rpc("web_import_hotels", { p_rows: [{ portalId: `SB${tag}`, name: "Sec B" }] });
  hotelB = (ib.data as { hotelIds: string[] }).hotelIds[0]!;
  const r = await B.db.from("reels").insert({ hotel_id: hotelB, ig_code: `sb${tag}`, ig_url: "https://x/b", scout_category: "Views", picked: true, pick_rank: 1 }).select("id").single();
  expect(r.error).toBeNull();
  reelB = r.data!.id;
  const c = await B.db.from("clips").insert({ hotel_id: hotelB, reel_id: reelB, category: "Views", slot: 1, local_name: "b.mp4" }).select("id").single();
  expect(c.error).toBeNull();
  clipB = c.data!.id;
  const { data: j } = await svc.from("jobs").select("id").eq("hotel_id", hotelA).eq("type", "find_account").single();
  jobA = j!.id;
  await svc.from("jobs").update({ status: "failed" }).eq("id", jobA);
});

afterAll(async () => {
  await svc.storage.from("frames").remove([`websec/${tag}.txt`]);
  await svc.from("hotels").delete().in("portal_id", [`SA${tag}`, `SB${tag}`]);
  for (const id of tempUsers) await svc.auth.admin.deleteUser(id);
});

describe("C1: MVP RPCs are admin-only for signed-in users", () => {
  it("sourcer gets 42501 from every MVP job RPC", async () => {
    const calls: [string, object][] = [
      ["enqueue_job", { p_type: "scout_reels", p_runner: "cloud", p_payload: { hotelId: hotelB } }],
      ["apply_qc_action", { p_clip_id: clipB, p_action: "approve" }],
      ["retry_job", { p_id: jobA }],
      ["replace_clip_reel", { p_clip_id: clipB, p_reason: "x" }],
      ["check_hotel_complete", { p_hotel_id: hotelB }],
      ["claim_job", { p_runner: "cloud", p_worker: "x" }],
      ["complete_job", { p_id: jobA, p_worker: "x" }],
      ["fail_job", { p_id: jobA, p_worker: "x", p_error: "x" }],
      ["touch_job", { p_id: jobA, p_worker: "x" }],
      ["requeue_stale_jobs", {}],
      ["pause_runner_jobs", { p_runner: "local", p_until: new Date().toISOString() }],
    ];
    for (const [fn, args] of calls) {
      const r = await A.db.rpc(fn, args);
      expect(r.error?.code, fn).toBe("42501");
    }
  });

  it("internal cores and the removed trust helpers are not callable", async () => {
    for (const fn of ["_enqueue_job_core", "_retry_job_core", "_replace_clip_reel_core", "_web_replace_clip_reel_core", "_require_admin_caller"]) {
      const r = await A.db.rpc(fn, {});
      expect(r.error, fn).not.toBeNull();
    }
    for (const fn of ["web_trust", "require_admin_or_trusted"]) {
      const r = await admin.rpc(fn, {});
      expect(r.error, fn).not.toBeNull(); // dropped
    }
  });

  it("admin keeps the MVP dashboard flows (enqueue_job, retry_job)", async () => {
    const en = await admin.rpc("enqueue_job", { p_type: "scout_reels", p_runner: "cloud", p_payload: { hotelId: hotelA }, p_dedupe_key: `admin:${tag}` });
    expect(en.error).toBeNull();
    const rr = await admin.rpc("retry_job", { p_id: jobA });
    expect(rr.error).toBeNull();
    await svc.from("jobs").delete().eq("id", (en.data as { id: string }).id);
    await svc.from("jobs").update({ status: "failed" }).eq("id", jobA);
  });

  it("GraphQL is disabled (chained mutations cannot share a transaction)", async () => {
    const res = await fetch(`${SUPABASE_URL}/graphql/v1`, {
      method: "POST",
      headers: { apikey: ANON_KEY, authorization: `Bearer ${A.token}`, "content-type": "application/json" },
      body: JSON.stringify({ query: `mutation { web_import_hotels(p_rows: "[]") retry_job(p_id: "${jobA}") { id } }` }),
    });
    const body = (await res.json()) as { data?: unknown; errors?: { message: string }[] };
    expect(body.errors?.length ?? 0).toBeGreaterThan(0);
    const { data } = await svc.from("jobs").select("status").eq("id", jobA).single();
    expect(data?.status).toBe("failed");
  });

  it("web_delete_hotel: only the owner (or an admin) can remove a hotel", async () => {
    const tmp = await A.db.rpc("web_import_hotels", { p_rows: [{ portalId: `SD${tag}`, name: "Sec Delete" }] });
    const id = (tmp.data as { hotelIds: string[] }).hotelIds[0]!;
    expect((await B.db.rpc("web_delete_hotel", { p_hotel_id: id })).error?.code).toBe("42501");
    expect((await R.db.rpc("web_delete_hotel", { p_hotel_id: id })).error?.code).toBe("42501");
    expect((await A.db.rpc("web_delete_hotel", { p_hotel_id: id })).error).toBeNull();
    const { data } = await svc.from("hotels").select("id").eq("id", id);
    expect(data).toEqual([]);
  });

  it("web_run_now: owner requeues own failed job, other users are refused", async () => {
    await svc.from("jobs").update({ status: "failed", not_before: new Date(Date.now() + 3_600_000).toISOString() }).eq("id", jobA);
    const denied = await B.db.rpc("web_run_now", { p_hotel_id: hotelA });
    expect(denied.error?.code).toBe("42501");
    const ok = await A.db.rpc("web_run_now", { p_hotel_id: hotelA });
    expect(ok.error).toBeNull();
    const { data: after } = await svc.from("jobs").select("status, not_before, attempts").eq("id", jobA).single();
    expect(after).toMatchObject({ status: "queued", attempts: 0 });
    expect(Date.parse(after!.not_before as string)).toBeLessThanOrEqual(Date.now() + 5_000);
    await svc.from("jobs").update({ status: "failed" }).eq("id", jobA);
  });

  it("raw SQL: web_* then retry_job in one transaction as a sourcer still fails", () => {
    const claims = JSON.stringify({ sub: A.id, role: "authenticated" });
    const r = psql(`begin;
set local role authenticated;
select set_config('request.jwt.claims', '${claims}', true);
select public.web_import_hotels('[]'::jsonb);
select public.web_retry_job('${jobA}');
select (public.retry_job('${jobA}')).id;
rollback;`);
    if (!r) return; // docker/psql not available: covered by the PostgREST checks above
    expect(r.ok).toBe(false);
    expect(r.out).toMatch(/admin only/);
    const r2 = psql(`begin;
set local role authenticated;
select set_config('request.jwt.claims', '${claims}', true);
select public.web_import_hotels('[]'::jsonb);
select (public._enqueue_job_core('scout_reels','cloud', jsonb_build_object('hotelId','${hotelB}'))).id;
rollback;`);
    expect(r2!.ok).toBe(false);
    expect(r2!.out).toMatch(/permission denied/);
  });
});

describe("H1: dedupe keys are per hotel; payload ids must belong to the hotel", () => {
  it("cannot reference another hotel's clip/reel in a payload", async () => {
    const c = await A.db.rpc("web_enqueue_job", { p_type: "revise_clip", p_payload: { hotelId: hotelA, clipId: clipB, remark: "x" }, p_dedupe_key: `revise_clip:${clipB}` });
    expect(c.error?.code).toBe("42501");
    const r = await A.db.rpc("web_enqueue_job", { p_type: "download_reel", p_payload: { hotelId: hotelA, reelId: reelB, igCode: "x" }, p_dedupe_key: `download_reel:${reelB}` });
    expect(r.error?.code).toBe("42501");
  });

  it("a squatted key on another hotel does not block the victim's job", async () => {
    const key = `download_reel:${reelB}`;
    const sq = await A.db.rpc("web_enqueue_job", { p_type: "scout_reels", p_payload: { hotelId: hotelA }, p_dedupe_key: key });
    expect(sq.error).toBeNull();
    const mine = await B.db.rpc("web_enqueue_job", { p_type: "download_reel", p_payload: { hotelId: hotelB, reelId: reelB, igCode: "x" }, p_dedupe_key: key });
    expect(mine.error).toBeNull();
    expect(mine.data).toMatchObject({ hotel_id: hotelB, type: "download_reel" });
    expect((mine.data as { id: string }).id).not.toBe((sq.data as { id: string }).id);
    // same hotel + key still dedupes
    const again = await B.db.rpc("web_enqueue_job", { p_type: "download_reel", p_payload: { hotelId: hotelB, reelId: reelB, igCode: "x" }, p_dedupe_key: key });
    expect((again.data as { id: string }).id).toBe((mine.data as { id: string }).id);
    await svc.from("jobs").delete().in("id", [(sq.data as { id: string }).id, (mine.data as { id: string }).id]);
  });
});

describe("M1 / L1: storage and app_secrets", () => {
  it("inactive users cannot read storage; active members can", async () => {
    const path = `websec/${tag}.txt`;
    expect((await svc.storage.from("frames").upload(path, new Blob(["x"]), { upsert: true })).error).toBeNull();
    const x = await X.db.storage.from("frames").download(path);
    expect(x.error).not.toBeNull();
    const a = await A.db.storage.from("frames").download(path);
    expect(a.error).toBeNull();
  });

  it("reviewers cannot read app_secrets; sourcers can", async () => {
    const r = await R.db.from("app_secrets").select("name");
    expect(r.data ?? []).toHaveLength(0);
    const a = await A.db.from("app_secrets").select("name").eq("name", "anthropic_api_key");
    expect(a.data).toHaveLength(1);
  });
});

describe("L2: worker budget columns only via RPCs", () => {
  it("owner cannot raise budget, reset usage or lift the pause directly", async () => {
    for (const patch of [{ daily_budget: 100000 }, { requests_today: 0 }, { requests_day: "2000-01-01" }, { ig_paused_until: null }]) {
      const r = await A.db.from("workers").update(patch).eq("id", workerA);
      expect(r.error, JSON.stringify(patch)).not.toBeNull();
    }
    const ins = await A.db.from("workers").insert({ id: crypto.randomUUID(), user_id: A.id, daily_budget: 100000 });
    expect(ins.error).not.toBeNull();
    const ok = await A.db.from("workers").update({ browser: "chrome" }).eq("id", workerA).select("browser");
    expect(ok.data).toEqual([{ browser: "chrome" }]);
  });
});

describe("L3: events forging", () => {
  it("clients insert only client kinds, own user, own hotel", async () => {
    const bad: object[] = [
      { entity: "hotel", entity_id: hotelA, kind: "hotel_assigned", data: {} },
      { entity: "job", entity_id: "x", kind: "llm_call", data: { costUsd: 99 } },
      { entity: "job", entity_id: "x", hotel_id: hotelA, kind: "job_done", data: {} },
      { entity: "job", entity_id: "x", hotel_id: hotelB, kind: "llm_call", data: { costUsd: 1 } },
      { entity: "app", entity_id: "webapp", kind: "client_log", data: {}, user_id: B.id },
    ];
    for (const row of bad) expect((await A.db.from("events").insert(row)).error, JSON.stringify(row)).not.toBeNull();
    expect((await A.db.from("events").insert({ entity: "app", entity_id: "webapp", kind: "client_log", data: {} })).error).toBeNull();
    expect((await A.db.from("events").insert({ entity: "job", entity_id: "x", hotel_id: hotelA, kind: "llm_call", data: { costUsd: 0 } })).error).toBeNull();
  });
});

describe("L4 / L5 / L6", () => {
  it("web_replace_clip_reel is a no-op for an already reviewed clip", async () => {
    await svc.from("clips").update({ qc_status: "approved" }).eq("id", clipB);
    const r = await B.db.rpc("web_replace_clip_reel", { p_clip_id: clipB, p_reason: "inspector" });
    expect(r.error).toBeNull();
    expect(r.data).toBeNull();
    const { data } = await svc.from("reels").select("discarded").eq("id", reelB).single();
    expect(data?.discarded).toBe(false);
  });

  it("web_requeue_stale clamps the timeout to >= 1 minute", async () => {
    await svc.from("jobs").update({ status: "running", locked_by: workerA, heartbeat_at: new Date(Date.now() - 20_000).toISOString(), started_at: new Date().toISOString() }).eq("id", jobA);
    expect((await A.db.rpc("web_requeue_stale", { p_timeout: "0 seconds" })).error).toBeNull();
    const { data } = await svc.from("jobs").select("status").eq("id", jobA).single();
    expect(data?.status).toBe("running");
    await svc.from("jobs").update({ status: "failed", locked_by: null }).eq("id", jobA);
  });

  it("IG pause also holds back find_account", async () => {
    await svc.from("jobs").update({ status: "queued", not_before: new Date(Date.now() - 1000).toISOString() }).eq("id", jobA);
    expect((await A.db.rpc("web_ig_pause", { p_until: new Date(Date.now() + 3_600_000).toISOString(), p_status: "challenge" })).error).toBeNull();
    const none = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["find_account"] });
    expect(none.data).toEqual([]);
    expect((await A.db.rpc("web_ig_pause", { p_until: null, p_status: "ok" })).error).toBeNull();
    const got = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["find_account"] }).maybeSingle<{ id: string }>();
    expect(got.data?.id).toBe(jobA);
    await svc.from("jobs").update({ status: "failed", locked_by: null }).eq("id", jobA);
  });
});

describe("L9: clips.poster_b64 is bare base64 only (migration 20261210000002)", () => {
  it("owner can store bare base64, empty or null; data: URLs and other text are rejected", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a]).toString("base64"); // padded
    for (const ok of [jpeg, "/9j/4AAQ", "", null]) {
      const r = await B.db.from("clips").update({ poster_b64: ok }).eq("id", clipB);
      expect(r.error, String(ok)).toBeNull();
    }
    for (const bad of [
      `data:image/jpeg;base64,${jpeg}`,
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "PHN2Zz4=\" onerror=\"x",
      "abc", // not a multiple of 4
      "ab=c",
      "a".repeat(60_004),
    ]) {
      const r = await B.db.from("clips").update({ poster_b64: bad }).eq("id", clipB);
      expect(r.error?.code, bad.slice(0, 40)).toBe("23514");
    }
  });
});
