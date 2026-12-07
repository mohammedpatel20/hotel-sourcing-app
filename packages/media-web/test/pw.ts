// @playwright/test is installed under apps/web only (no dependency here). Load that copy at runtime (same instance the
// CLI uses) via require; types come from test/tsconfig.json `paths` (type-only import, erased at runtime).
import { createRequire } from "node:module";
import type * as PW from "@playwright/test";

const pw = createRequire(import.meta.url)("../../../apps/web/node_modules/@playwright/test") as typeof PW;
export const test = pw.test;
export const expect = pw.expect;
export type Page = PW.Page;
