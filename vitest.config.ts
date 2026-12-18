import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "unit",
          include: [
            "packages/**/test/**/*.test.ts",
            "apps/worker/test/**/*.test.ts",
            "apps/ig-runner/test/**/*.test.ts",
            "apps/webapp/test/**/*.test.ts",
            "apps/extension/test/**/*.test.ts",
            "eval/**/*.test.ts",
            "scripts/ops/test/**/*.test.ts",
          ],
          exclude: ["**/node_modules/**"],
          passWithNoTests: true,
        },
      },
      {
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          testTimeout: 60_000,
          hookTimeout: 60_000,
          passWithNoTests: true,
        },
      },
      {
        test: {
          name: "pipeline",
          include: ["tests/e2e-pipeline/**/*.test.ts"],
          testTimeout: 300_000,
          hookTimeout: 120_000,
          fileParallelism: false,
        },
      },
    ],
  },
});
