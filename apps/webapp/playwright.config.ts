import { defineConfig, devices } from "@playwright/test";

// Web app e2e (QA W4.3). Local Supabase must be up (`supabase status`) and seeded (`pnpm exec tsx scripts/dev/web-seed.ts`).
//  - project "chrome": mock bridge + replay LLM, dev server on 3200, real Google Chrome headless (channel "chrome").
//  - project "extension": real unpacked extension in Playwright's bundled Chromium (branded Chrome ignores
//    --load-extension), throwaway profile, dev server on 3201 with VITE_BRIDGE=extension. Build the extension first, in dev
//    mode (only dev builds trust localhost origins): `pnpm --filter @hsa/extension build --dev`.
// Run: `pnpm --filter @hsa/webapp e2e` (both) or `... e2e --project chrome`.
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };
const EXT_ID = process.env.VITE_EXTENSION_ID ?? "fohmobnmgijkpiplkbppnbhgdpdncook";

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "./test-results",
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "chrome", testIgnore: /extension(-visibility)?\.spec\.ts/, use: { ...desktop, channel: "chrome", headless: true, baseURL: "http://localhost:3200" } },
    { name: "extension", testMatch: /extension(-visibility)?\.spec\.ts/, use: { ...desktop, baseURL: "http://localhost:3201" } },
  ],
  webServer: [
    {
      command: "pnpm exec vite --port 3200 --strictPort --bypass-lock",
      url: "http://localhost:3200",
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_BRIDGE: "mock", VITE_LLM_MODE: "replay" },
    },
    {
      command: "pnpm exec vite --port 3201 --strictPort --bypass-lock",
      url: "http://localhost:3201",
      reuseExistingServer: false,
      timeout: 120_000,
      env: { VITE_BRIDGE: "extension", VITE_LLM_MODE: "replay", VITE_EXTENSION_ID: EXT_ID },
    },
  ],
});
