import { defineConfig, devices } from "@playwright/test";

// Mock project: own dev server with MSW on MOCK_PORT (3100 is the docker web container in real mode).
// Real project (E2E_REAL=1): hits the running real stack at REAL_URL (default http://localhost:3100); no server is started.
const mockPort = Number(process.env.E2E_PORT ?? 3101);
const real = process.env.E2E_REAL === "1";
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 } };

export default defineConfig({
  testDir: "./e2e",
  timeout: process.env.E2E_REAL === "1" ? 90_000 : 30_000,
  fullyParallel: false,
  workers: 1,
  retries: 1,
  expect: { timeout: process.env.E2E_REAL === "1" ? 60_000 : 10_000 }, // real: dev server compiles routes lazily in docker
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  projects: real
    ? [{ name: "real", testMatch: /real(-pipeline)?\.spec\.ts/, use: { ...desktop, baseURL: process.env.REAL_URL ?? "http://localhost:3100" } }]
    : [{ name: "desktop", testIgnore: /real(-pipeline)?\.spec\.ts/, use: { ...desktop, baseURL: `http://localhost:${mockPort}` } }],
  webServer: real
    ? undefined
    : {
        command: `pnpm --filter @hsa/web exec next dev -p ${mockPort}`,
        url: `http://localhost:${mockPort}/login`,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
        env: { NEXT_PUBLIC_API_MOCKS: "1" },
      },
});
