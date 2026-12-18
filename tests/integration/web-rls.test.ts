// W1.2/W1.3 browser app: RLS + web_* RPC ownership (local Supabase; run `pnpm exec tsx scripts/dev/web-seed.ts` once).
// Seeded users (admin/sourcer1/sourcer2) are used for read checks and the admin reassign. Job/QC flows use
// temporary active sourcers/reviewer created here, so the test never claims jobs that belong to a dev's real data.
import { createClient, type SupabaseClient } from "../../packages/shared/node_modules/@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ANON_KEY, SERVICE_KEY, SUPABASE_URL } from "./helpers";

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const svc = createClient(SUPABASE_URL, SERVICE_KEY, opts);
const anon = () => createClient(SUPABASE_URL, ANON_KEY, opts);
const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const TABLES = ["hotels", "reels", "clips", "jobs", "events", "runners", "profiles", "workers", "app_secrets", "app_meta",
  "hotel_summary", "hotel_costs", "user_costs", "clips_current"];

async function signIn(email: string, passwords = ["localdev123"]): Promise<SupabaseClient> {
  for (const password of passwords) {
    const c = createClient(SUPABASE_URL, ANON_KEY, opts);
    const { error } = await c.auth.signInWithPassword({ email, password });
    if (!error) return c;
  }
  throw new Error(`sign-in failed for ${email} (run scripts/dev/web-seed.ts)`);
}

const tempUsers: string[] = [];
async function tempUser(name: string, role: "sourcer" | "reviewer" | null): Promise<{ id: string; db: SupabaseClient }> {
  const email = `webrls-${name}-${tag}@local.test`;
  const { data, error } = await svc.auth.admin.createUser({ email, password: "localdev123", email_confirm: true });
  if (error) throw error;
  tempUsers.push(data.user.id);
  if (role) {
    const up = await svc.from("profiles").update({ role, active: true }).eq("user_id", data.user.id);
    if (up.error) throw up.error;
  }
  return { id: data.user.id, db: await signIn(email) };
}

let admin: SupabaseClient, s1: SupabaseClient;
let A: { id: string; db: SupabaseClient }, B: { id: string; db: SupabaseClient };
let R: { id: string; db: SupabaseClient }, X: { id: string; db: SupabaseClient };
const workerA = crypto.randomUUID(), workerA2 = crypto.randomUUID(), workerB = crypto.randomUUID();
let hotelA = "", hotelB = "";

beforeAll(async () => {
  admin = await signIn("admin@local.test", ["localdev123", "admin12345"]);
  s1 = await signIn("sourcer1@local.test");
  A = await tempUser("a", "sourcer");
  B = await tempUser("b", "sourcer");
  R = await tempUser("r", "reviewer");
  X = await tempUser("x", null); // trigger-created profile: inactive
  for (const [u, w] of [[A, workerA], [A, workerA2], [B, workerB]] as const) {
    const { error } = await u.db.rpc("web_worker_heartbeat", { p_worker: w, p_browser: "test", p_ext_version: "0.1.0", p_app_version: "0.1.0", p_ig_status: "ok" });
    expect(error).toBeNull();
  }
  const ia = await A.db.rpc("web_import_hotels", { p_rows: [{ portalId: `WA${tag}`, name: "Web A", city: "X", igHint: "a" }] });
  expect(ia.error).toBeNull();
  hotelA = (ia.data as { hotelIds: string[] }).hotelIds[0]!;
  const ib = await B.db.rpc("web_import_hotels", { p_rows: [{ portalId: `WB${tag}`, name: "Web B" }] });
  hotelB = (ib.data as { hotelIds: string[] }).hotelIds[0]!;
});

afterAll(async () => {
  await svc.from("hotels").delete().in("portal_id", [`WA${tag}`, `WB${tag}`]);
  for (const id of tempUsers) await svc.auth.admin.deleteUser(id);
});

describe("anon", () => {
  it("reads nothing from any table or view", async () => {
    const db = anon();
    for (const t of TABLES) {
      const { data, error } = await db.from(t).select("*").limit(1);
      expect(error !== null || (data ?? []).length === 0, `anon read ${t}`).toBe(true);
    }
  });
  it("cannot read app_secrets or call web RPCs", async () => {
    const db = anon();
    const s = await db.from("app_secrets").select("value");
    expect(s.data ?? []).toHaveLength(0);
    const r = await db.rpc("web_import_hotels", { p_rows: [] });
    expect(r.error).not.toBeNull();
    const q = await db.rpc("enqueue_job", { p_type: "find_account", p_runner: "cloud", p_payload: {} });
    expect(q.error).not.toBeNull();
  });
});

describe("app_secrets / profiles", () => {
  it("active team members read app_secrets; inactive users do not; only admin writes", async () => {
    const r1 = await s1.from("app_secrets").select("name, value").eq("name", "anthropic_api_key");
    expect(r1.data).toHaveLength(1);
    const rx = await X.db.from("app_secrets").select("name");
    expect(rx.data ?? []).toHaveLength(0);
    const w = await s1.from("app_secrets").update({ value: "hacked" }).eq("name", "anthropic_api_key").select();
    expect(w.data ?? []).toHaveLength(0);
    const ins = await s1.from("app_secrets").insert({ name: `x${tag}`, value: "v" });
    expect(ins.error).not.toBeNull();
  });
  it("new users get an inactive profile and see only their own profile", async () => {
    const { data } = await X.db.from("profiles").select("user_id, active, role");
    expect(data).toEqual([{ user_id: X.id, active: false, role: "sourcer" }]);
    const imp = await X.db.rpc("web_import_hotels", { p_rows: [{ portalId: `WX${tag}`, name: "nope" }] });
    expect(imp.error?.code).toBe("42501");
  });
  it("sourcer cannot change roles", async () => {
    const up = await A.db.from("profiles").update({ role: "admin" }).eq("user_id", A.id).select();
    expect(up.data ?? []).toHaveLength(0);
  });
});

describe("ownership", () => {
  it("import sets owner + enqueues find_account; team sees it", async () => {
    const { data: h } = await B.db.from("hotel_summary").select("owner_id, status").eq("id", hotelA).single();
    expect(h).toEqual({ owner_id: A.id, status: "finding" });
    const { data: j } = await B.db.from("jobs").select("type, status").eq("hotel_id", hotelA);
    expect(j).toEqual([{ type: "find_account", status: "queued" }]);
    const dup = await A.db.rpc("web_import_hotels", { p_rows: [{ portalId: `WA${tag}`, name: "dup" }] });
    expect(dup.data).toMatchObject({ inserted: 0, skipped: 1 });
    // the MVP worker (service role claim_job) never takes jobs of owned hotels
    const mvp = await svc.rpc("claim_job", { p_runner: "cloud", p_worker: "itest-web", p_hotel_ids: [hotelA] });
    expect(mvp.data).toEqual([]);
  });

  it("B cannot write A's hotels/reels/clips/jobs", async () => {
    const up = await B.db.from("hotels").update({ notes: "x" }).eq("id", hotelA).select();
    expect(up.data ?? []).toHaveLength(0);
    const steal = await A.db.from("hotels").update({ owner_id: B.id }).eq("id", hotelA).select();
    expect(steal.error).not.toBeNull();
    const reel = await B.db.from("reels").insert({ hotel_id: hotelA, ig_code: `b${tag}`, ig_url: "https://x" });
    expect(reel.error).not.toBeNull();
    const job = await B.db.from("jobs").insert({ type: "scout_reels", runner: "cloud", hotel_id: hotelA, payload: { hotelId: hotelA } });
    expect(job.error).not.toBeNull();
    const en = await B.db.rpc("web_enqueue_job", { p_type: "scout_reels", p_payload: { hotelId: hotelA } });
    expect(en.error?.code).toBe("42501");
    const mvp = await B.db.rpc("enqueue_job", { p_type: "scout_reels", p_runner: "cloud", p_payload: { hotelId: hotelA } });
    expect(mvp.error?.code).toBe("42501");
    const ev = await B.db.from("events").insert({ entity: "hotel", entity_id: hotelA, hotel_id: hotelA, kind: "x" });
    expect(ev.error).not.toBeNull();
  });

  it("owner writes reels/clips; B cannot update A's clip", async () => {
    const r = await A.db.from("reels")
      .insert([
        { hotel_id: hotelA, ig_code: `a1${tag}`, ig_url: "https://x/1", scout_category: "Views", picked: true, pick_rank: 1, raw_local: true },
        { hotel_id: hotelA, ig_code: `a2${tag}`, ig_url: "https://x/2", scout_category: "Views", picked: false, pick_rank: 2, raw_local: true },
      ])
      .select("id");
    expect(r.error).toBeNull();
    const c = await A.db.from("clips")
      .insert({ hotel_id: hotelA, reel_id: r.data![0]!.id, category: "Views", slot: 1, local_name: `WA${tag}_Views_1.mp4`, poster_b64: "AAAA" })
      .select("id").single();
    expect(c.error).toBeNull();
    const bu = await B.db.from("clips").update({ remark: "x" }).eq("id", c.data!.id).select();
    expect(bu.data ?? []).toHaveLength(0);
    const big = await A.db.from("clips").update({ poster_b64: "A".repeat(60_001) }).eq("id", c.data!.id);
    expect(big.error).not.toBeNull();
  });
});

describe("jobs", () => {
  it("B cannot claim A's jobs; A claims and completes; B cannot complete A's job", async () => {
    const b = await B.db.rpc("web_claim_job", { p_worker: workerB, p_types: ["find_account"] });
    expect((b.data as { hotel_id: string }[]).some((j) => j.hotel_id === hotelA)).toBe(false);
    const bw = await B.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["find_account"] });
    expect(bw.error?.code).toBe("42501");
    const a = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["find_account"] }).maybeSingle<{ id: string; hotel_id: string; status: string; locked_by: string }>();
    expect(a.data).toMatchObject({ hotel_id: hotelA, status: "running", locked_by: workerA });
    const touch = await A.db.rpc("web_touch_job", { p_id: a.data!.id, p_worker: workerA });
    expect(touch.data).toBe(true);
    const bc = await B.db.rpc("web_complete_job", { p_id: a.data!.id, p_worker: workerB });
    expect(bc.error?.code).toBe("42501");
    const other = await A.db.rpc("web_complete_job", { p_id: a.data!.id, p_worker: workerA2 });
    expect(other.data).toEqual([]); // not the holder -> no-op
    const done = await A.db.rpc("web_complete_job", { p_id: a.data!.id, p_worker: workerA }).maybeSingle<{ status: string }>();
    expect(done.data?.status).toBe("done");
  });

  it("fail_job retries, then p_permanent fails; web_retry_job requeues", async () => {
    const en = await A.db.rpc("web_enqueue_job", { p_type: "scout_reels", p_payload: { hotelId: hotelA }, p_dedupe_key: `scout:${tag}` });
    expect(en.error).toBeNull();
    const c1 = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["scout_reels"] }).maybeSingle<{ id: string }>();
    const f1 = await A.db.rpc("web_fail_job", { p_id: c1.data!.id, p_worker: workerA, p_error: "boom", p_retry_delay_seconds: 0 }).maybeSingle<{ status: string }>();
    expect(f1.data?.status).toBe("queued");
    const c2 = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["scout_reels"] }).maybeSingle<{ id: string }>();
    const f2 = await A.db.rpc("web_fail_job", { p_id: c2.data!.id, p_worker: workerA, p_error: "bad", p_permanent: true }).maybeSingle<{ status: string }>();
    expect(f2.data?.status).toBe("failed");
    const br = await B.db.rpc("web_retry_job", { p_id: c2.data!.id });
    expect(br.error?.code).toBe("42501");
    const rr = await A.db.rpc("web_retry_job", { p_id: c2.data!.id }).maybeSingle<{ status: string }>();
    expect(rr.data?.status).toBe("queued");
    await svc.from("jobs").delete().eq("id", c2.data!.id);
  });

  it("claim skips IG jobs while paused", async () => {
    const en = await A.db.rpc("web_enqueue_job", { p_type: "list_reels", p_payload: { hotelId: hotelA, handle: "a" }, p_dedupe_key: `list:${tag}` });
    expect(en.error).toBeNull();
    expect((await A.db.rpc("web_ig_pause", { p_until: new Date(Date.now() + 3_600_000).toISOString(), p_status: "challenge" })).error).toBeNull();
    const w = await A.db.from("workers").select("ig_status, ig_paused_until").eq("id", workerA2).single();
    expect(w.data?.ig_status).toBe("challenge");
    const none = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["list_reels", "download_reel"] });
    expect(none.data).toEqual([]);
    expect((await A.db.rpc("web_ig_pause", { p_until: null, p_status: "ok" })).error).toBeNull();
    const got = await A.db.rpc("web_claim_job", { p_worker: workerA, p_types: ["list_reels"] }).maybeSingle<{ id: string; type: string }>();
    expect(got.data?.type).toBe("list_reels");
    // leave it running for the reassign test
  });

  it("IG budget stops at the limit, shared across the user's workers", async () => {
    await svc.from("workers").update({ daily_budget: 3 }).in("id", [workerA, workerA2]);
    const take = async (w: string, n: number) => (await A.db.rpc("web_ig_take_budget", { p_worker: w, p_n: n })).data;
    expect(await take(workerA, 2)).toBe(true);
    expect(await take(workerA2, 1)).toBe(true);
    expect(await take(workerA, 1)).toBe(false);
    expect(await take(workerA2, 1)).toBe(false);
    const bt = await B.db.rpc("web_ig_take_budget", { p_worker: workerA, p_n: 1 });
    expect(bt.error?.code).toBe("42501");
  });

  it("web_requeue_stale only touches the caller's hotels", async () => {
    const n = await B.db.rpc("web_requeue_stale", { p_timeout: "0 seconds" });
    expect(n.error).toBeNull();
    const { data } = await svc.from("jobs").select("status").eq("hotel_id", hotelA).eq("type", "list_reels").single();
    expect(data?.status).toBe("running");
  });
});

describe("QC", () => {
  it("reviewer / other sourcer cannot QC; owner can (reject -> next reel, raw_local -> inspect_and_cut)", async () => {
    const { data: clip } = await svc.from("clips").select("id").eq("hotel_id", hotelA).single();
    const args = { p_clip_id: clip!.id, p_action: "reject", p_rating: 2, p_remark: "text", p_reject_code: "on_screen_text" };
    expect((await R.db.rpc("web_apply_qc_action", args)).error?.code).toBe("42501");
    expect((await B.db.rpc("web_apply_qc_action", args)).error?.code).toBe("42501");
    expect((await B.db.rpc("apply_qc_action", { p_clip_id: clip!.id, p_action: "approve" })).error?.code).toBe("42501");
    const ok = await A.db.rpc("web_apply_qc_action", args);
    expect(ok.error).toBeNull();
    const res = ok.data as { clip: { qc_status: string; reject_code: string }; enqueued_job_id: string };
    expect(res.clip).toMatchObject({ qc_status: "rejected", reject_code: "on_screen_text" });
    const { data: j } = await svc.from("jobs").select("type, payload").eq("id", res.enqueued_job_id).single();
    expect(j).toMatchObject({ type: "inspect_and_cut", payload: { slot: 1, version: 2 } });
  });

  it("web_replace_clip_reel: owner only (auto-reject); clips_current has the web columns", async () => {
    const { data: reel } = await svc.from("reels").select("id").eq("hotel_id", hotelA).eq("picked", true).eq("discarded", false).single();
    const ins = await A.db.from("clips").insert({ hotel_id: hotelA, reel_id: reel!.id, category: "Views", slot: 1, version: 2, local_name: "v2.mp4", sha256: "ab", poster_b64: "AA==", size_bytes: 10 }).select("id").single();
    expect(ins.error).toBeNull();
    const cur = await B.db.from("clips_current").select("local_name, size_bytes, sha256, poster_b64").eq("id", ins.data!.id).single();
    expect(cur.data).toEqual({ local_name: "v2.mp4", size_bytes: 10, sha256: "ab", poster_b64: "AA==" });
    expect((await B.db.rpc("web_replace_clip_reel", { p_clip_id: ins.data!.id, p_reason: "inspector" })).error?.code).toBe("42501");
    expect((await R.db.rpc("web_replace_clip_reel", { p_clip_id: ins.data!.id, p_reason: "inspector" })).error?.code).toBe("42501");
    // A: no backup reel left in Views -> slot_unfilled, returns null; clip rejected
    const ok = await A.db.rpc("web_replace_clip_reel", { p_clip_id: ins.data!.id, p_reason: "inspector" });
    expect(ok.error).toBeNull();
    expect(ok.data).toBeNull();
    const { data: c } = await svc.from("clips").select("qc_status").eq("id", ins.data!.id).single();
    expect(c?.qc_status).toBe("rejected");
    const { data: ev } = await svc.from("events").select("kind").eq("entity_id", ins.data!.id).eq("kind", "slot_unfilled");
    expect(ev).toHaveLength(1);
  });

  it("owner approves a clip; admin can QC any hotel", async () => {
    const { data: reel } = await A.db.from("reels").insert({ hotel_id: hotelA, ig_code: `a3${tag}`, ig_url: "https://x/3", scout_category: "Rooms", picked: true, pick_rank: 1 }).select("id").single();
    const ins = await A.db.from("clips").insert({ hotel_id: hotelA, reel_id: reel!.id, category: "Rooms", slot: 1, local_name: "r1.mp4" }).select("id").single();
    expect(ins.error).toBeNull();
    const args = { p_clip_id: ins.data!.id, p_action: "approve", p_rating: 5 };
    // the three submission checks are required to approve; unknown codes do not count
    for (const p_checks of [undefined, null, ["right_hotel", "ig_handle"], ["right_hotel", "ig_handle", "bogus"]]) {
      expect((await admin.rpc("web_apply_qc_action", { ...args, p_checks })).error?.code).toBe("22023");
    }
    const ok = await admin.rpc("web_apply_qc_action", { ...args, p_checks: ["video_match", "right_hotel", "ig_handle", "ig_handle"] });
    expect(ok.error).toBeNull();
    expect((ok.data as { clip: object }).clip).toMatchObject({ qc_status: "approved", checks: ["right_hotel", "ig_handle", "video_match"] });
  });
});

describe("admin", () => {
  it("only admin reassigns; reassign resets raw_local and requeues running jobs", async () => {
    const no = await A.db.rpc("web_assign_hotel", { p_hotel_id: hotelA, p_owner: B.id });
    expect(no.error?.code).toBe("42501");
    const bad = await admin.rpc("web_assign_hotel", { p_hotel_id: hotelA, p_owner: X.id });
    expect(bad.error?.code).toBe("22023");
    const ok = await admin.rpc("web_assign_hotel", { p_hotel_id: hotelA, p_owner: B.id });
    expect(ok.error).toBeNull();
    const { data: h } = await svc.from("hotels").select("owner_id").eq("id", hotelA).single();
    expect(h?.owner_id).toBe(B.id);
    const { data: reels } = await svc.from("reels").select("raw_local").eq("hotel_id", hotelA);
    expect(reels!.every((r) => !r.raw_local)).toBe(true);
    const { data: jobs } = await svc.from("jobs").select("status").eq("hotel_id", hotelA).eq("status", "running");
    expect(jobs).toEqual([]);
    const { data: requeued } = await svc.from("jobs").delete().eq("hotel_id", hotelA).eq("type", "list_reels").select("status, error");
    expect(requeued).toEqual([{ status: "queued", error: "requeued: hotel reassigned" }]); // deleted: MVP job-loop test waits for an empty local queue
    // now A has lost write access, B has it
    const up = await A.db.from("hotels").update({ notes: "x" }).eq("id", hotelA).select();
    expect(up.data ?? []).toHaveLength(0);
    const upB = await B.db.from("hotels").update({ notes: "mine" }).eq("id", hotelA).select();
    expect(upB.data).toHaveLength(1);
  });

  it("user_costs aggregates llm_call events per user", async () => {
    const ev = await B.db.from("events").insert({ entity: "hotel", entity_id: hotelB, hotel_id: hotelB, kind: "llm_call", data: { costUsd: 0.0123, model: "test" } });
    expect(ev.error).toBeNull();
    const { data } = await B.db.from("user_costs").select("llm_calls, cost_usd").eq("user_id", B.id);
    expect(data).toEqual([{ llm_calls: 1, cost_usd: 0.0123 }]);
  });
});
