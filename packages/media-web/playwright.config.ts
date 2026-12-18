// plain object (no import): @playwright/test is resolved for test files via test/tsconfig.json paths

// Real Google Chrome (bundled Chromium has no H.264 encoder), headless, against the Vite-served harness.
export default {
  testDir: "./test/e2e",
  timeout: 180_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { channel: "chrome", headless: true, baseURL: "http://127.0.0.1:3215" },
  webServer: {
    command: "pnpm exec vite --config test/vite.config.ts",
    url: "http://127.0.0.1:3215/harness/index.html",
    reuseExistingServer: false,
    timeout: 60_000,
  },
};
