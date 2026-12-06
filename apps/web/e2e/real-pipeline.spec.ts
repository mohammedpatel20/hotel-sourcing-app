import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";

// @real @pipeline: opens a hotel produced by `make pipeline-demo` (real worker output: pending clips in Storage),
// plays a clip (signed URL 200), approves one, needs-edits one with a remark, then runs the worker (scoped with
// JOB_HOTEL_IDS) until revise_clip yields v2 and checks the UI shows it. Opt in with E2E_REAL=1.
// Hotel: REAL_PIPELINE_HOTEL_ID, else the newest DEMO* hotel with >= 2 pending clips. NOTE: it mutates that hotel's clips
// (use a throwaway demo hotel, not the one kept for Mo).
test.skip(process.env.E2E_REAL !== "1", "set E2E_REAL=1 to run against the real stack");
test.describe.configure({ mode: "serial" });

const repoRoot = resolve(process.cwd(), "../..");
if (existsSync(resolve(repoRoot, ".env"))) process.loadEnvFile(resolve(repoRoot, ".env"));
const sb = () =>
  createClient(process.env.SUPABASE_URL ?? "http://127.0.0.1:55321", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", { auth: { persistSession: false } });

let hotelId = "";
test.beforeAll(async () => {
  const db = sb();
  if (process.env.REAL_PIPELINE_HOTEL_ID) hotelId = process.env.REAL_PIPELINE_HOTEL_ID;
  else {
    const { data } = await db.from("hotels").select("id,portal_id").like("portal_id", "DEMO%").order("created_at", { ascending: false }).limit(10);
    for (const h of data ?? []) {
      const { count } = await db.from("clips_current").select("id", { count: "exact", head: true }).eq("hotel_id", h.id).eq("qc_status", "pending");
      if ((count ?? 0) >= 2) { hotelId = h.id; break; }
    }
  }
  expect(hotelId, "no demo hotel with >= 2 pending clips; run `make pipeline-demo`").not.toBe("");
});

async function runWorkerUntil(pred: () => Promise<boolean>, timeoutMs: number) {
  const child = spawn("node", ["--import", "tsx", "apps/worker/src/main.ts"], {
    cwd: repoRoot,
    env: { ...process.env, JOB_HOTEL_IDS: hotelId, IG_SOURCE: "fixture", LLM_MODE: "replay", LLM_RECORD: "0", EXPORT_TARGET: "local", LOG_PRETTY: "0", LOG_LEVEL: "warn", WORKER_POLL_MS: "500" },
    stdio: "ignore",
  });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      if (await pred()) return true;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return false;
  } finally {
    child.kill("SIGTERM");
  }
}

test("@real @pipeline play, approve, needs-edits -> worker -> v2 appears", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@local.test");
  await page.getByLabel("Password").fill("admin12345");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Hotels" })).toBeVisible();

  await page.goto(`/hotels/${hotelId}`);
  const pending = page.locator('[data-testid="clip-card"][data-status="pending"]');
  await expect(pending.first()).toBeVisible();
  const before = await pending.count();
  expect(before).toBeGreaterThanOrEqual(2);
  const idA = (await pending.nth(0).getAttribute("data-clip-id"))!;
  const idB = (await pending.nth(1).getAttribute("data-clip-id"))!;
  const cardA = page.locator(`[data-clip-id="${idA}"]`);
  const cardB = page.locator(`[data-clip-id="${idB}"]`);

  // play: signed URL serves the real encoded mp4
  const src = await cardA.locator("video").getAttribute("src");
  expect(src).toMatch(/\/storage\/v1\/object\/sign\/clips\/.+token=/);
  const res = await page.request.get(src!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("video");
  expect((await res.body()).length).toBeGreaterThan(10_000);

  // approve A
  await cardA.getByRole("button", { name: "Approve" }).click();
  await expect(cardA).toHaveAttribute("data-status", "approved");

  // needs editing B (remark required)
  await cardB.getByRole("textbox").fill("tighten the start, cut the first second");
  await cardB.getByRole("button", { name: "Needs editing" }).click();
  await expect(cardB).toHaveAttribute("data-status", "needs_editing");

  const db = sb();
  await expect
    .poll(async () => (await db.from("clips").select("qc_status").eq("id", idA).single()).data?.qc_status, { timeout: 15_000 })
    .toBe("approved");
  const jobs = await db.from("jobs").select("id,status").eq("hotel_id", hotelId).eq("type", "revise_clip").in("status", ["queued", "running"]);
  expect(jobs.data?.length).toBeGreaterThanOrEqual(1);

  // worker loop produces v2 for B's slot
  const { data: b1 } = await db.from("clips").select("category,slot").eq("id", idB).single();
  const v2 = async () =>
    ((await db.from("clips").select("id").eq("hotel_id", hotelId).eq("category", b1!.category).eq("slot", b1!.slot).eq("version", 2)).data?.length ?? 0) > 0;
  expect(await runWorkerUntil(v2, 120_000), "revise_clip did not produce v2 within 120 s").toBe(true);

  // UI shows v2 pending (realtime or reload)
  await page.reload();
  const v2card = page.locator('[data-testid="clip-card"]', { hasText: "v2" });
  await expect(v2card.first()).toBeVisible();
  await expect(v2card.first()).toHaveAttribute("data-status", "pending");
  const v2src = await v2card.first().locator("video").getAttribute("src");
  expect((await page.request.get(v2src!)).status()).toBe(200);
});
