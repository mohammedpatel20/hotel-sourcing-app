// Full chain against local Supabase with the mock extension + replay/synthetic LLM (QA W4.3):
// sourcer1 imports 2 hotels -> Start processing -> clips reach QC -> approve / needs editing (revise v2) /
// reject (replacement reel) -> export -> hotel exported + mock bridge got hotel.export with the right names/CSV.
// Then: sourcer2 sees sourcer1's hotel read-only (poster note), admin reassigns a hotel on the Team screen, and the new
// owner's pipeline (its own mock bridge = another computer's folder) re-creates the clip files, plays one and exports.
// The pipeline and the mock bridge live in the sourcer1 tab, so that tab only navigates in-app (hash changes):
// a reload would drop the mock's in-memory "downloaded" reels.
import { expect, test, type Page } from "@playwright/test";
import { CATEGORIES } from "@hsa/shared/rules";
import { createClient } from "@supabase/supabase-js";
import { cleanup, hotelsByPrefix, login, mockCalls, RUN, sbEnv, service, userId } from "./helpers";

type Clip = { id: string; hotel_id: string; reel_id: string; category: string; slot: number; version: number; qc_status: string; duration_s: number | null; local_name: string | null };
type Job = { id: string; type: string; status: string; error: string | null; hotel_id: string };

const A = { portalId: `${RUN}A`, name: `QA Alpha ${RUN}` };
const B = { portalId: `${RUN}B`, name: `QA Beta ${RUN}` };

async function clipsOf(hotelId: string): Promise<Clip[]> {
  const { data, error } = await service().from("clips").select("*").eq("hotel_id", hotelId);
  if (error) throw error;
  return data as Clip[];
}
async function jobsOf(hotelIds: string[]): Promise<Job[]> {
  const { data, error } = await service().from("jobs").select("id, type, status, error, hotel_id").in("hotel_id", hotelIds);
  if (error) throw error;
  return data as Job[];
}
const current = (rows: Clip[]) => {
  const m = new Map<string, Clip>();
  for (const c of rows) {
    const k = `${c.category}:${c.slot}`;
    if (!m.has(k) || m.get(k)!.version < c.version) m.set(k, c);
  }
  return [...m.values()];
};
/** Wait until no queued/running job is left for these hotels; fail fast on failed jobs. */
async function waitIdle(hotelIds: string[], what: string, timeoutMs = 180_000) {
  await expect
    .poll(
      async () => {
        const jobs = await jobsOf(hotelIds);
        const failed = jobs.filter((j) => j.status === "failed");
        if (failed.length) throw new Error(`failed jobs while waiting for ${what}: ${failed.map((j) => `${j.type}: ${j.error}`).join(" | ")}`);
        return jobs.filter((j) => j.status === "queued" || j.status === "running").map((j) => j.type);
      },
      { timeout: timeoutMs, intervals: [1000], message: what },
    )
    .toEqual([]);
}
async function hashNav(page: Page, hash: string) {
  await page.evaluate((h) => (window.location.hash = h), hash);
}
/** The review panel for a clip; selects its tile first when the clip is not the one open. */
function card(page: Page, clipId: string) {
  return page.locator(`[data-testid="clip-card"][data-clip-id="${clipId}"]`);
}
function tile(page: Page, clipId: string) {
  return page.locator(`[data-testid="clip-tile"][data-clip-id="${clipId}"]`);
}
async function open(page: Page, clipId: string) {
  const c = card(page, clipId);
  if (!(await c.isVisible())) await tile(page, clipId).click();
  await expect(c).toBeVisible();
  return c;
}

/** Approve is refused until the three submission checks are ticked. */
async function approve(page: Page, clipId: string) {
  const c = await open(page, clipId);
  await c.getByTestId("qc-approve").click();
  await expect(c).toHaveAttribute("data-status", "pending");
  for (const k of ["right_hotel", "ig_handle", "video_match"]) await c.getByTestId(`check-${k}`).check();
  await c.getByTestId("qc-approve").click();
}

test.describe.serial("web app pipeline e2e", () => {
  let page: Page;
  let hotelA = "";
  let hotelB = "";
  const qc = { approved: [] as string[], edited: "", rejected: "" };

  test.beforeAll(async ({ browser }) => {
    await cleanup();
    page = await browser.newPage();
    page.on("pageerror", (e) => console.error("[pageerror]", e.message));
    page.on("console", (m) => {
      if (m.type() !== "error" && m.type() !== "warning") return;
      void Promise.all(m.args().map((a) => a.jsonValue().catch(() => "?")))
        .then((v) => console.warn(`[browser ${m.type()}]`, JSON.stringify(v).slice(0, 600), m.location().url))
        .catch(() => {});
    });
  });
  test.afterAll(async () => {
    await page?.close();
    if (!process.env.E2E_KEEP) await cleanup(); // E2E_KEEP=1 leaves the rows for inspection

  });

  test("sourcer1 imports a CSV of 2 hotels", async () => {
    await login(page, "sourcer1");
    await page.getByTestId("import-open").click();
    const csv = `hotel_id,hotel_name,city,country,ig_hint\n${A.portalId},${A.name},Lisbon,Portugal,\n${B.portalId},${B.name},Porto,Portugal,\n`;
    await page.getByTestId("import-csv").fill(csv);
    await page.getByTestId("import-submit").click();
    await expect(page.getByTestId("import-result")).toContainText("Inserted 2, skipped 0");
    await page.keyboard.press("Escape");
    const rows = await hotelsByPrefix();
    expect(rows.map((r) => r.portal_id)).toEqual([A.portalId, B.portalId]);
    const s1 = await userId("sourcer1@local.test");
    expect(rows.every((r) => r.owner_id === s1)).toBe(true);
    hotelA = rows[0]!.id;
    hotelB = rows[1]!.id;
    await expect(page.getByTestId("hotel-row").filter({ hasText: A.portalId })).toBeVisible();
    // job freshly created must read as seconds/minutes ago, not hours (FE lead: "12h ago")
    await page.getByTestId("nav-jobs").click();
    await page.getByRole("button", { name: "Queued" }).click().catch(() => {});
    const jobRow = page.locator("tr").filter({ hasText: A.portalId }).first();
    await expect(jobRow).toContainText(/\d+[sm] ago/);
    await page.getByTestId("nav-hotels").click();
  });

  test("Start processing runs the pipeline until clips reach QC", async () => {
    test.setTimeout(240_000);
    // importing started the work by itself
    await expect(page.getByTestId("status-bar")).toHaveAttribute("data-running", "true");
    await waitIdle([hotelA, hotelB], "pipeline to reach QC");
    for (const id of [hotelA, hotelB]) {
      const cur = current(await clipsOf(id));
      const pending = cur.filter((c) => c.qc_status === "pending");
      expect(pending.length, `pending clips for ${id}`).toBeGreaterThanOrEqual(5);
      expect(pending.every((c) => c.local_name)).toBe(true);
    }
    const hotels = await hotelsByPrefix();
    for (const h of hotels) {
      expect(h.verdict).toBe("go");
      expect(h.status).toBe("reviewing");
    }
    // LLM calls ran in replay/synthetic mode and were recorded per user (events.user_id from the JWT)
    const { data: ev } = await service().from("events").select("kind, user_id").eq("hotel_id", hotelA).eq("kind", "llm_call");
    expect(ev!.length).toBeGreaterThan(0);
    expect(new Set(ev!.map((e) => e.user_id))).toEqual(new Set([await userId("sourcer1@local.test")]));
  });

  test("QC: approve, needs editing (revise -> v2), reject (replacement)", async () => {
    test.setTimeout(240_000);
    await hashNav(page, `#/hotels/${hotelA}`);
    await expect(page.getByTestId("hotel-name")).toHaveText(A.name);
    const cur = current(await clipsOf(hotelA)).filter((c) => c.qc_status === "pending");
    // needs editing on the longest clip (synthetic Reviser trims 1 s each side -> same reel, v2)
    const byLen = [...cur].sort((a, b) => (b.duration_s ?? 0) - (a.duration_s ?? 0));
    qc.edited = byLen[0]!.id;
    // reject a clip whose category has an unused reel left (replacement); approve 3 others
    const { data: reels } = await service().from("reels").select("id, scout_category, picked, discarded").eq("hotel_id", hotelA);
    const spare = (cat: string) => (reels as { scout_category: string; picked: boolean; discarded: boolean }[]).some((r) => r.scout_category === cat && !r.picked && !r.discarded);
    const rejectable = byLen.slice(1).find((c) => spare(c.category));
    expect(rejectable, "a clip with a spare same-category reel").toBeTruthy();
    qc.rejected = rejectable!.id;
    qc.approved = byLen.filter((c) => c.id !== qc.edited && c.id !== qc.rejected).slice(0, 3).map((c) => c.id);

    for (const id of qc.approved) {
      await approve(page, id);
      await expect(tile(page, id)).toHaveAttribute("data-status", "approved");
    }
    // owner plays the local clip through the bridge (clip.read -> blob URL)
    await open(page, qc.edited);
    await expect(card(page, qc.edited).getByTestId("clip-video")).toBeVisible();
    await card(page, qc.edited).getByTestId("qc-remark").fill("Trim the shaky start and the end");
    await card(page, qc.edited).getByTestId("qc-needs_editing").click();
    await expect(tile(page, qc.edited)).toHaveAttribute("data-status", "needs_editing");

    await open(page, qc.rejected);
    await card(page, qc.rejected).getByTestId("reject-reason").selectOption({ index: 1 });
    await card(page, qc.rejected).getByTestId("qc-remark").fill("Not usable");
    await card(page, qc.rejected).getByTestId("qc-reject").click();
    await expect(tile(page, qc.rejected)).toHaveAttribute("data-status", "rejected");

    const db = await clipsOf(hotelA);
    expect(db.filter((c) => qc.approved.includes(c.id)).every((c) => c.qc_status === "approved")).toBe(true);

    await waitIdle([hotelA], "revise + replacement");
    const after = await clipsOf(hotelA);
    const edited = after.find((c) => c.id === qc.edited)!;
    const rejected = after.find((c) => c.id === qc.rejected)!;
    const v2 = after.find((c) => c.category === edited.category && c.slot === edited.slot && c.version === edited.version + 1);
    expect(v2, "revised clip v2").toBeTruthy();
    expect(v2!.reel_id).toBe(edited.reel_id);
    expect(v2!.qc_status).toBe("pending");
    const repl = after.find((c) => c.category === rejected.category && c.slot === rejected.slot && c.version === rejected.version + 1);
    expect(repl, "replacement clip").toBeTruthy();
    expect(repl!.reel_id).not.toBe(rejected.reel_id);
    expect(repl!.qc_status).toBe("pending");
    const { data: oldReel } = await service().from("reels").select("discarded").eq("id", rejected.reel_id).single();
    expect(oldReel!.discarded).toBe(true);

    // the UI shows the new versions (realtime/refresh) and the v2 can be approved
    await expect(tile(page, v2!.id)).toHaveAttribute("title", /v2/);
    await approve(page, v2!.id);
    await expect(tile(page, v2!.id)).toHaveAttribute("data-status", "approved");
    qc.approved.push(v2!.id);
    await expect(page.getByTestId("approved-count")).toHaveText(`Approved ${qc.approved.length}/10`);
  });

  test("export writes the approved clips with the right names and CSV", async () => {
    test.setTimeout(120_000);
    page.once("dialog", (d) => void d.accept()); // "N clip(s) still pending review" confirm
    await page.getByTestId("export-hotel").click();
    await expect
      .poll(async () => (await hotelsByPrefix()).find((h) => h.id === hotelA)?.status, { timeout: 90_000, intervals: [1000] })
      .toBe("exported");

    const calls = await mockCalls(page, "hotel.export");
    expect(calls).toHaveLength(1);
    const call = calls[0] as unknown as { hotelId: string; folderName: string; files: { from: string; to: string }[]; csv: string };
    expect(call.hotelId).toBe(hotelA);
    expect(call.folderName).toBe(`${A.portalId} - ${A.name}`);

    const approved = current(await clipsOf(hotelA)).filter((c) => c.qc_status === "approved");
    expect(new Set(approved.map((c) => c.id))).toEqual(new Set(qc.approved));
    expect(call.files.map((f) => f.from).sort()).toEqual(approved.map((c) => c.local_name!).sort());
    // {HotelName}_{category}_{NN}.mp4, category priority order, NN restarts per category
    const order = CATEGORIES.map((c) => c.slug as string);
    const expected: string[] = [];
    for (const slug of order) {
      const n = approved.filter((c) => c.category === slug).length;
      for (let i = 1; i <= n; i++) expected.push(`${A.name}_${slug}_${String(i).padStart(2, "0")}.mp4`);
    }
    expect(call.files.map((f) => f.to)).toEqual(expected);

    const lines = call.csv.trim().split("\n");
    expect(lines[0]).toBe("hotel_id,hotel_name,city,country,file_name,reel_url,category,right_hotel,ig_handle,video_match,rating,notes,exported_at");
    expect(lines).toHaveLength(expected.length + 1); // one row per clip
    expected.forEach((f, k) => {
      expect(lines[k + 1]).toContain(`${A.portalId},${A.name},Lisbon,Portugal,${f},https://www.instagram.com/reel/`);
      expect(lines[k + 1]).toContain(",yes,yes,yes,");
    });

    expect(await mockCalls(page, "hotel.cleanupRaw")).toHaveLength(1);
    const { data: reels } = await service().from("reels").select("raw_local").eq("hotel_id", hotelA);
    expect((reels as { raw_local: boolean }[]).every((r) => !r.raw_local)).toBe(true);
    await expect(page.getByTestId("progress-line")).toContainText("Done.");

    await page.getByTestId("pipeline-toggle").click();
    await expect(page.getByTestId("status-bar")).toHaveAttribute("data-running", "false");
  });

  test("sourcer2 cannot QC sourcer1's hotel (poster + owner note)", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    try {
      await login(p2, "sourcer2");
      await p2.goto(`/#/hotels/${hotelB}`);
      await expect(p2.getByTestId("hotel-name")).toHaveText(B.name);
      await expect(p2.getByTestId("not-owner")).toBeVisible();
      await expect(p2.getByTestId("export-hotel")).toHaveCount(0);
      const first = p2.getByTestId("clip-card").first();
      await expect(first).toBeVisible();
      await expect(first.getByTestId("clip-poster")).toBeVisible();
      await expect(first).toContainText("QC on owner's computer");
      await expect(first.getByTestId("qc-approve")).toBeDisabled();
      await expect(p2.getByTestId("clip-video")).toHaveCount(0);
      // the RPC refuses too (RLS/owner check), not just the UI
      const clipId = await first.getAttribute("data-clip-id");
      const token = await p2.evaluate(() => (JSON.parse(localStorage.getItem("hsa-webapp-auth")!) as { access_token: string }).access_token);
      const asS2 = createClient(sbEnv().API_URL!, sbEnv().ANON_KEY!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false } });
      const r = await asS2.rpc("web_apply_qc_action", { p_clip_id: clipId, p_action: "approve", p_rating: null, p_remark: null, p_reject_code: null });
      expect(r.error?.code).toBe("42501");
    } finally {
      await ctx.close();
    }
  });

  test("admin reassigns a hotel on the Team screen", async ({ browser }) => {
    const ctx = await browser.newContext();
    const pa = await ctx.newPage();
    try {
      await login(pa, "admin");
      await pa.getByTestId("nav-team").click();
      await pa.getByLabel("Search hotels").fill(B.portalId);
      const row = pa.getByTestId("assign-row").filter({ hasText: B.portalId });
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Sourcer 1");
      await row.getByTestId("assign-owner").selectOption({ label: "Sourcer 2" });
      await row.getByTestId("assign-submit").click();
      await expect(row).toContainText("Sourcer 2");
      const s2 = await userId("sourcer2@local.test");
      const h = (await hotelsByPrefix()).find((x) => x.id === hotelB)!;
      expect(h.owner_id).toBe(s2);
      const { data: reels } = await service().from("reels").select("raw_local").eq("hotel_id", hotelB);
      expect((reels as { raw_local: boolean }[]).every((r) => !r.raw_local)).toBe(true);
      // the files are on sourcer1's disk: no clip of the hotel has a file on the new owner's computer yet
      expect((await clipsOf(hotelB)).every((c) => c.local_name === null)).toBe(true);
      const { data: ev } = await service().from("events").select("kind").eq("hotel_id", hotelB).eq("kind", "hotel_assigned");
      expect(ev!.length).toBe(1);
    } finally {
      await ctx.close();
    }
  });

  test("new owner: clips are re-created on this computer (same cuts), play, approve and export", async ({ browser }) => {
    test.setTimeout(180_000);
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    p2.on("pageerror", (e) => console.error("[pageerror s2]", e.message));
    try {
      const rowsBefore = await clipsOf(hotelB);
      const live = current(rowsBefore).filter((c) => c.qc_status === "pending" || c.qc_status === "approved");
      expect(live.length).toBeGreaterThanOrEqual(5);
      await login(p2, "sourcer2");
      await hashNav(p2, `#/hotels/${hotelB}`);
      await expect(p2.getByTestId("hotel-name")).toHaveText(B.name);
      await expect(p2.getByTestId("not-owner")).toHaveCount(0);
      const target = live.find((c) => c.qc_status === "pending")!;
      await open(p2, target.id);
      // poster + "preparing" until the pipeline made the file here; QC is disabled meanwhile
      await expect(card(p2, target.id).getByTestId("clip-preparing")).toBeAttached();
      await expect(card(p2, target.id)).toContainText("Preparing on this computer");
      await expect(card(p2, target.id).getByTestId("qc-approve")).toBeDisabled();

      await p2.getByTestId("pipeline-toggle").click();
      await expect(p2.getByTestId("status-bar")).toHaveAttribute("data-running", "true");
      const liveIds = new Set(live.map((c) => c.id));
      await expect
        .poll(async () => (await clipsOf(hotelB)).filter((c) => liveIds.has(c.id) && !c.local_name).length, { timeout: 120_000, intervals: [1000], message: "clip files re-created" })
        .toBe(0);
      const rowsAfter = await clipsOf(hotelB);
      expect(rowsAfter).toHaveLength(rowsBefore.length); // same rows: no new versions, no LLM re-inspection
      for (const c of live) {
        const now = rowsAfter.find((r) => r.id === c.id)!;
        expect(now.version).toBe(c.version);
        expect(now.qc_status).toBe(c.qc_status);
        expect(now.local_name).toBe(`${c.id}_v${c.version}.mp4`);
      }
      const cuts = await mockCalls(p2, "clip.cut");
      expect(new Set(cuts.filter((c) => liveIds.has(c.clipId as string)).map((c) => c.clipId))).toEqual(liveIds);
      expect((await mockCalls(p2, "reel.download")).length).toBeGreaterThan(0);

      // the new owner plays the clip from this computer's folder and can QC it now
      await open(p2, target.id);
      await expect(card(p2, target.id).getByTestId("clip-video")).toBeVisible();
      const toApprove = live.filter((c) => c.qc_status === "pending").slice(0, 2).map((c) => c.id);
      for (const id of toApprove) {
        await approve(p2, id);
        await expect(tile(p2, id)).toHaveAttribute("data-status", "approved");
      }

      p2.once("dialog", (d) => void d.accept());
      await p2.getByTestId("export-hotel").click();
      await expect
        .poll(async () => (await hotelsByPrefix()).find((h) => h.id === hotelB)?.status, { timeout: 90_000, intervals: [1000] })
        .toBe("exported");
      const exp = (await mockCalls(p2, "hotel.export")) as unknown as { hotelId: string; files: { from: string }[] }[];
      expect(exp).toHaveLength(1);
      expect(exp[0]!.hotelId).toBe(hotelB);
      const approved = current(await clipsOf(hotelB)).filter((c) => c.qc_status === "approved");
      expect(approved.map((c) => c.id).sort()).toEqual([...toApprove].sort());
      expect(exp[0]!.files.map((f) => f.from).sort()).toEqual(approved.map((c) => c.local_name!).sort());
      const jobs = (await jobsOf([hotelB])).filter((j) => j.type === "export_hotel");
      expect(jobs.map((j) => j.status)).toEqual(["done"]);

      await p2.getByTestId("pipeline-toggle").click();
      await expect(p2.getByTestId("status-bar")).toHaveAttribute("data-running", "false");
    } finally {
      await ctx.close();
    }
  });
});
