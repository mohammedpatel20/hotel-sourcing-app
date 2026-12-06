import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/.next/**", "**/node_modules/**", "**/dist/**", "**/coverage/**", "supabase/**", "**/fixtures/**", "**/next-env.d.ts", "scripts/browser/**", "data/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["apps/worker/**/*.ts", "apps/ig-runner/**/*.ts", "packages/shared/src/**/*.ts"],
    rules: { "no-console": "error" },
  },
  {
    files: ["**/test/**/*.ts", "**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
);
