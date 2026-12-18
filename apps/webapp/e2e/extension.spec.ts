// Extension integration smoke (QA W6.1): the real unpacked extension (apps/extension/dist) in Playwright's bundled
// Chromium (branded Chrome ignores --load-extension) with a throwaway profile, talking to the real web app built
// with VITE_BRIDGE=extension on :3201. Never the user's profile, never Instagram (no login, no IG requests).
// Build first, dev mode (trusts localhost:3200/3201): `pnpm --filter @hsa/extension build --dev`.
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { login } from "./helpers";

const DIST = resolve(import.meta.dirname, "../../extension/dist");
const EXT_ID = readFileSync(resolve(import.meta.dirname, "../../extension/EXTENSION_ID"), "utf8").trim();

let ctx: BrowserContext;

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures object pattern
test.beforeAll(async ({}, info) => {
  test.skip(!existsSync(resolve(DIST, "manifest.json")), "extension not built (pnpm --filter @hsa/extension build --dev)");
  ctx = await chromium.launchPersistentContext(info.outputPath("profile"), {
    channel: "chromium", // full Chromium in new headless mode (the headless shell cannot load extensions)
    headless: true,
    viewport: { width: 1440, height: 900 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
});
test.afterAll(async () => {
  await ctx?.close();
});

test("extension loads with the fixed ID and the web app sees it connected, no folder", async ({ baseURL }) => {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent("serviceworker");
  expect(new URL(sw.url()).host).toBe(EXT_ID);

  const page = await ctx.newPage();
  page.on("console", (m) => {
    if (m.type() === "error") console.warn("[browser error]", m.text().slice(0, 300));
  });
  await page.goto(`${baseURL}/#/login`);
  await login(page, "sourcer1");
  await page.getByTestId("nav-settings").click();
  const ext = page.getByTestId("settings-extension");
  await expect(ext.getByTestId("ext-state")).toHaveText("connected");
  await expect(ext).toContainText("extension"); // Mode row
  await expect(ext).toContainText(EXT_ID);
  await expect(ext).toContainText("0.2.2");
  const folder = page.getByTestId("settings-folder");
  await expect(folder).toContainText("No folder chosen.");
  await expect(folder.getByText("no", { exact: true })).toBeVisible();
  await expect(page.getByTestId("banners")).toContainText("Choose the folder on your computer");
  await expect(page.getByTestId("banners")).not.toContainText("extension is not answering");
  await expect(page.getByTestId("status-bar")).toContainText("Press Start");

  // "Open extension settings" opens the side panel, or (when Chrome refuses without a gesture) the settings tab.
  // The side panel is not a Playwright page, so only the tab fallback is observable here.
  const opened = ctx.waitForEvent("page", { timeout: 3000 }).catch(() => null);
  await page.getByTestId("open-ext-settings").click();
  const settings = await opened;
  if (settings) {
    await settings.waitForLoadState();
    expect(settings.url()).toContain(`chrome-extension://${EXT_ID}/`);
    await settings.close();
  }
  await page.close();
});

test("a non-allow-listed origin cannot reach the extension", async () => {
  // same server, different origin ([::1] is not in externally_connectable / the sender.origin allow-list)
  const page = await ctx.newPage();
  await page.goto("http://[::1]:3201/#/login");
  await expect(page.getByTestId("login-form")).toBeVisible();
  const hasRuntime = await page.evaluate(() => Boolean((globalThis as { chrome?: { runtime?: { sendMessage?: unknown } } }).chrome?.runtime?.sendMessage));
  expect(hasRuntime).toBe(false);
  await page.close();
});

test("a new build on disk is picked up without touching chrome://extensions", async ({ baseURL }, info) => {
  const dist = info.outputPath("dist");
  cpSync(DIST, dist, { recursive: true });
  const c = await chromium.launchPersistentContext(info.outputPath("profile2"), {
    channel: "chromium", headless: true, ignoreDefaultArgs: ["--disable-extensions"], args: ["--enable-unsafe-extension-debugging"],
  });
  try {
    // Developer mode + Load unpacked, like a user does it (--load-extension would be disabled by a reload).
    const ext = await c.newPage();
    await ext.goto("chrome://extensions");
    await ext.evaluate(() => (globalThis as unknown as { chrome: { developerPrivate: { updateProfileConfiguration(o: object): Promise<void> } } }).chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
    const cdp = await c.browser()!.newBrowserCDPSession();
    await cdp.send("Extensions.loadUnpacked" as never, { path: dist } as never);
    const page = await c.newPage();
    await page.goto(`${baseURL}/#/login`);
    await login(page, "sourcer1");
    await page.getByTestId("nav-settings").click();
    await expect(page.getByTestId("settings-extension")).toContainText("0.2.2");
    const oldId = (JSON.parse(readFileSync(resolve(dist, "build.json"), "utf8")) as { id: string }).id;
    writeFileSync(resolve(dist, "background.js"), readFileSync(resolve(dist, "background.js"), "utf8").replaceAll(oldId, "next").replace('"0.2.2"', '"0.2.99"'));
    writeFileSync(resolve(dist, "build.json"), JSON.stringify({ id: "next" }));
    await expect(page.getByTestId("settings-extension")).toContainText("0.2.99", { timeout: 40_000 });
  } finally {
    await c.close();
  }
});
