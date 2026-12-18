import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/.next/**", "**/node_modules/**", "**/dist/**", "**/coverage/**", "supabase/**", "**/fixtures/**", "**/next-env.d.ts", "scripts/browser/**", "data/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/worker/**/*.ts", "apps/ig-runner/**/*.ts", "packages/shared/src/**/*.ts", "apps/webapp/src/**/*.{ts,tsx}", "apps/extension/src/**/*.ts", "packages/media-web/src/**/*.ts", "packages/ig-bridge/src/**/*.ts"],
    rules: { "no-console": "error" },
  },
  {
    rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }] },
  },
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly", console: "readonly", URL: "readonly" } },
  },
  {
    files: ["**/test/**/*.ts", "**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
