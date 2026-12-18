// Visibility + manual-run smoke with the real unpacked extension (throwaway profile; never Instagram, never the user's
// profile): Activity drawer in the web app, Run-step bar on the Hotels page, and the extension panel's folder-engine
// line, Instagram status and Activity log. Build first: `pnpm --filter @hsa/extension build --dev`.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { cleanup, insertHotel, login, RUN, service, userId, USERS } from "./helpers";

const DIST = resolve(import.meta.dirname, "../../extension/dist");
const EXT_ID = readFileSync(resolve(import.meta.dirname, "../../extension/EXTENSION_ID"), "utf8").trim();
let ctx: BrowserContext;

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures object pattern
test.beforeAll(async ({}, info) => {
  test.skip(!existsSync(resolve(DIST, "manifest.json")), "extension not built (pnpm --filter @hsa/extension build --dev)");
  ctx = await chromium.launchPersistentContext(info.outputPath("profile"), {
    channel: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
});
test.afterAll(async () => {
  await ctx?.close();
  await cleanup();
});

test("activity drawer, run-step bar and extension panel visibility", async ({ baseURL }) => {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  expect(new URL(sw.url()).host).toBe(EXT_ID);

  const me = await userId(USERS.sourcer1.email);
  const hotelId = await insertHotel(`${RUN}V1`, "Visibility Test Hotel", me);
  await service().from("hotels").update({ status: "new" }).eq("id", hotelId);

  const page = await ctx.newPage();
  await page.goto(`${baseURL}/#/login`);
  await login(page, "sourcer1");
  await expect(page.getByTestId("banners")).not.toContainText("extension is not answering");

  // Details drawer; the missing folder is asked for but does not stop the work.
  await page.getByTestId("activity-toggle").click();
  await expect(page.getByTestId("activity-panel")).toBeVisible();
  await expect(page.getByTestId("banners")).toContainText("Choose the folder on your computer");
  await expect(page.getByTestId("now")).toHaveText("Paused. Press Start and keep this tab open.");

  // Run-step bar: select the hotel, queue "Full run" -> a queued find_account job for it.
  await page.getByTestId("nav-hotels").click();
  await page.getByPlaceholder("Search name or ID").fill(`${RUN}V1`);
  const row = page.getByTestId("hotel-row").filter({ hasText: `${RUN}V1` });
  await expect(row.getByTestId("progress-line")).toHaveText("Not started yet.");
  await page.getByTestId("select-mode").click();
  await row.getByTestId("hotel-select").check();
  await expect(page.getByTestId("run-bar")).toContainText("1 selected");
  await page.getByTestId("run-step").selectOption("list_reels");
  await expect(page.getByTestId("run-go")).toBeDisabled(); // no Instagram account yet
  await page.getByTestId("run-step").selectOption("find_account");
  await page.getByTestId("run-go").click();
  await expect(page.getByText(/Queued .* for 1 hotel/)).toBeVisible();
  const { data: jobs } = await service().from("jobs").select("type, status").eq("hotel_id", hotelId);
  expect(jobs).toEqual(expect.arrayContaining([expect.objectContaining({ type: "find_account", status: "queued" })]));

  // Extension panel (settings page): engine folder line, Instagram status without errors, activity log.
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${EXT_ID}/settings.html`);
  await expect(panel.getByTestId("folder-status")).toHaveText("no folder chosen");
  await panel.getByTestId("advanced").locator("summary").click();
  await expect(panel.getByTestId("engine-folder")).toContainText("no access");
  await expect(panel.getByTestId("ig-status")).toHaveText(/unknown|Not logged in|Logged in/);
  await expect(panel.getByTestId("ig-status")).not.toContainText("could not check");
  await expect(panel.getByTestId("activity").locator("li")).not.toHaveText(["Nothing yet."]);
  await panel.getByRole("button", { name: "Clear" }).click();
  await expect(panel.getByTestId("activity").locator("li")).toHaveText(["Nothing yet."]);
  await panel.close();
  await page.close();
});
