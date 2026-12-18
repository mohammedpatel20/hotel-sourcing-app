import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { expect, test } from "@playwright/test";

// @real: runs against the real local stack (Supabase 55321 + web without MSW). Opt in with E2E_REAL=1.
// Seeds its own hotel/reel/clip with the service role (test-only) so it does not depend on pipeline output.
test.skip(process.env.E2E_REAL !== "1", "set E2E_REAL=1 to run against the real stack");
test.describe.configure({ mode: "serial" });

const envFile = resolve(process.cwd(), "../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const PORTAL = `E2E${Date.now().toString(36).slice(-5).toUpperCase()}`;

const sb = () =>
  createClient(process.env.SUPABASE_URL ?? "http://127.0.0.1:55321", process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
    auth: { persistSession: false },
  });

let hotelId = "";
let clipId = "";
let path = "";

test.beforeAll(async () => {
  const db = sb();
  const h = await db.from("hotels").insert({ portal_id: PORTAL, name: `E2E Hotel ${PORTAL}`, status: "new" }).select("id").single();
  expect(h.error).toBeNull();
  hotelId = h.data!.id;
  const r = await db
    .from("reels")
    .insert({ hotel_id: hotelId, ig_code: `e2e${PORTAL}`, ig_url: `https://www.instagram.com/reel/e2e${PORTAL}/`, duration_s: 12 })
    .select("id")
    .single();
  expect(r.error).toBeNull();
  path = `e2e/${PORTAL}_Views_1.mp4`;
  const up = await db.storage.from("clips").upload(path, new Blob([new Uint8Array(2048)], { type: "video/mp4" }), { upsert: true });
  expect(up.error).toBeNull();
  const c = await db
    .from("clips")
    .insert({ hotel_id: hotelId, reel_id: r.data!.id, category: "Views", slot: 1, storage_path: path, duration_s: 12 })
    .select("id")
    .single();
  expect(c.error).toBeNull();
  clipId = c.data!.id;
  await db.from("events").insert({ entity: "hotel", entity_id: hotelId, hotel_id: hotelId, kind: "llm_call", data: { costUsd: 0.1234 } });
});

test.afterAll(async () => {
  const db = sb();
  if (hotelId) await db.from("hotels").delete().eq("id", hotelId);
  if (path) await db.storage.from("clips").remove([path]);
});

test("@real login, list with cost, realtime, signed clip URL, approve persists", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("admin@local.test");
  await page.getByLabel("Password").fill("admin12345");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Hotels" })).toBeVisible();

  // server-side search + cost from hotel_costs
  await page.getByLabel("Search").fill(PORTAL);
  const row = page.getByTestId("hotel-row");
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("hotel-cost")).toHaveText("$0.12");
  await expect(row).toContainText("new");

  // realtime: change the row in SQL, UI refetches without reload
  const upd = await sb().from("hotels").update({ status: "scouting" }).eq("id", hotelId);
  expect(upd.error).toBeNull();
  await expect(row).toContainText("scouting", { timeout: 10_000 });

  // hotel page: clip with signed URL
  await row.getByRole("link", { name: new RegExp(PORTAL) }).click();
  const card = page.getByTestId("clip-card");
  await expect(card).toHaveCount(1);
  await expect(card.locator("video")).toHaveAttribute("src", /\/storage\/v1\/object\/sign\/clips\/.+token=/);
  const res = await page.request.get((await card.locator("video").getAttribute("src"))!);
  expect(res.status()).toBe(200);

  // QC approve persists
  await card.getByRole("button", { name: "Approve" }).click();
  await expect(card).toHaveAttribute("data-status", "approved");
  await expect
    .poll(async () => (await sb().from("clips").select("qc_status").eq("id", clipId).single()).data?.qc_status, { timeout: 10_000 })
    .toBe("approved");
  await page.reload();
  await expect(page.getByTestId("clip-card")).toHaveAttribute("data-status", "approved");
});
