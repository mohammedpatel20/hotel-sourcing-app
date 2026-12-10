// Integration: job loop against the local Supabase stack (supabase start). Uses runner 'local' + list_reels jobs with
// unique dedupe keys; a beforeClaim gate makes the loops claim only this test's jobs, so other agents' data is untouched.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { enqueueArgs } from "../../packages/shared/src/schemas/jobs";
import { RetryableError, createServiceClient, runJobLoop, type JobHandler } from "../../packages/shared/src/jobs/index";
import { createLogger } from "../../packages/shared/src/logger";

function serviceKey(): string {
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) return process.env.SUPABASE_SERVICE_ROLE_KEY;
  const out = execFileSync("supabase", ["status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const m = /^SERVICE_ROLE_KEY="?([^"\n]+)"?/m.exec(out);
  if (!m) throw new Error("SERVICE_ROLE_KEY not found in `supabase status -o env`");
  return m[1]!;
}

const url = process.env.SUPABASE_URL ?? "http://127.0.0.1:55321";
const db = createServiceClient(url, serviceKey());
process.env.LOG_LEVEL ??= "warn";
const log = createLogger("itest");
const mine = new Set<string>();
let hotelId = "";

async function enqueue(): Promise<string> {
  const args = enqueueArgs(
    { type: "list_reels", payload: { hotelId, handle: `itest_${randomUUID().slice(0, 8)}`, limit: 5 } },
    // not_before in the past: our jobs sort before any other queued local job (e.g. list_reels left by other suites
    // running in parallel), so the onlyMine gate below cannot be blocked by them.
    { dedupeKey: `itest:${randomUUID()}`, notBefore: "2000-01-01T00:00:00Z" },
  );
  const { data, error } = await db.rpc("enqueue_job", args as never);
  if (error) throw error;
  const id = (data as { id: string }).id;
  mine.add(id);
  return id;
}

/** Claim only when the next runnable local job is one of ours. */
const onlyMine = async () => {
  const { data } = await db
    .from("jobs")
    .select("id")
    .eq("status", "queued")
    .eq("runner", "local")
    .lte("not_before", new Date().toISOString())
    .order("not_before")
    .order("created_at")
    .limit(1);
  return !!data?.[0] && mine.has(data[0].id);
};

async function job(id: string) {
  const { data, error } = await db.from("jobs").select("*").eq("id", id).single();
  if (error) throw error;
  return data;
}

async function until(pred: () => Promise<boolean>, ms = 20_000) {
  const t0 = Date.now();
  while (!(await pred())) {
    if (Date.now() - t0 > ms) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 100));
  }
}

function loop(workerId: string, handler: JobHandler, ac: AbortController) {
  return runJobLoop({ runner: "local", workerId, handlers: { list_reels: handler }, supabase: db, log, pollMs: 50, handleSignals: false, signal: ac.signal, beforeClaim: onlyMine });
}

// Own unowned hotel: since the web isolation migration (20261207000003) MVP claim_job skips web-owned hotels,
// so `hotels limit 1` could pick a sourcer's hotel and the loops would never claim.
beforeAll(async () => {
  const { data, error } = await db
    .from("hotels")
    .insert({ portal_id: `ITLOOP${Date.now().toString(36)}`, name: "Job loop itest", status: "listing", owner_id: null })
    .select("id")
    .single();
  if (error) throw error;
  hotelId = data.id;
});

afterAll(async () => {
  const ids = [...mine];
  if (ids.length) {
    await db.from("events").delete().in("entity_id", ids);
    await db.from("jobs").delete().in("id", ids);
  }
  await db.from("runners").delete().like("id", "itest-%");
  if (hotelId) await db.from("hotels").delete().eq("id", hotelId);
});

describe("job loop (local supabase)", () => {
  it("claims a job, runs the handler, marks it done", async () => {
    const id = await enqueue();
    const ac = new AbortController();
    const seen: string[] = [];
    const p = loop("itest-a", async (j) => void seen.push(j.id), ac);
    await until(async () => (await job(id)).status === "done");
    ac.abort();
    await p;
    expect(seen).toEqual([id]);
    const row = await job(id);
    expect(row).toMatchObject({ status: "done", attempts: 1, locked_by: null });
    const { data: events } = await db.from("events").select("kind").eq("entity_id", id);
    expect(events?.map((e) => e.kind)).toEqual(expect.arrayContaining(["job_enqueued", "job_started", "job_done"]));
  });

  it("RetryableError requeues with not_before in the future", async () => {
    const id = await enqueue();
    const ac = new AbortController();
    const before = Date.now();
    const p = loop("itest-b", async () => {
      throw new RetryableError("try later");
    }, ac);
    await until(async () => (await job(id)).attempts === 1 && (await job(id)).status === "queued");
    ac.abort();
    await p;
    const row = await job(id);
    expect(row.error).toContain("try later");
    expect(new Date(row.not_before).getTime()).toBeGreaterThan(before + 25_000);
  });

  it("complete_job / fail_job are no-ops for a worker that does not hold the job", async () => {
    const id = await enqueue();
    const { data: claimed } = await db.rpc("claim_job", { p_runner: "local", p_worker: "itest-c" }).maybeSingle();
    // Another local job could be first in line; only assert when we got ours.
    if ((claimed as { id?: string } | null)?.id !== id) return;
    const wrong = await db.rpc("complete_job", { p_id: id, p_worker: "itest-other" }).maybeSingle();
    expect(wrong.data).toBeNull();
    const wrongFail = await db.rpc("fail_job", { p_id: id, p_worker: "itest-other", p_error: "x" }).maybeSingle();
    expect(wrongFail.data).toBeNull();
    expect((await db.rpc("touch_job", { p_id: id, p_worker: "itest-other" })).data).toBe(false);
    expect((await db.rpc("touch_job", { p_id: id, p_worker: "itest-c" })).data).toBe(true);
    const ok = await db.rpc("complete_job", { p_id: id, p_worker: "itest-c" }).maybeSingle();
    expect((ok.data as { status: string }).status).toBe("done");
  });

  it("two loops never claim the same job", async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => enqueue()));
    const handled: Array<{ worker: string; id: string }> = [];
    const handler = (worker: string): JobHandler => async (j) => {
      handled.push({ worker, id: j.id });
      await new Promise((r) => setTimeout(r, 20));
    };
    const ac = new AbortController();
    const p = Promise.all([loop("itest-x", handler("x"), ac), loop("itest-y", handler("y"), ac)]);
    await until(async () => {
      const { data } = await db.from("jobs").select("status").in("id", ids);
      return !!data && data.every((r) => r.status === "done");
    });
    ac.abort();
    await p;
    expect(handled.map((h) => h.id).sort()).toEqual([...ids].sort());
    expect(new Set(handled.map((h) => h.id)).size).toBe(ids.length);
  });
});
