// e2e helpers. The service-role key is read from `supabase status -o env` here (test code only, never app code)
// and used for setup/assertions/cleanup of rows these tests create (portal IDs with the run prefix).
import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect, type Page } from "@playwright/test";

const ROOT = resolve(import.meta.dirname, "../../..");

let env: Record<string, string> | null = null;
export function sbEnv(): Record<string, string> {
  if (env) return env;
  const out = execSync("supabase status -o env", { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  env = Object.fromEntries(
    out
      .split("\n")
      .map((l) => /^([A-Z_]+)="?(.*?)"?$/.exec(l.trim()))
      .filter((m): m is RegExpExecArray => !!m)
      .map((m) => [m[1]!, m[2]!]),
  );
  return env;
}

let svc: SupabaseClient | null = null;
export function service(): SupabaseClient {
  svc ??= createClient(sbEnv().API_URL!, sbEnv().SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  return svc;
}

export const USERS = {
  sourcer1: { email: "sourcer1@local.test", password: "localdev123" },
  sourcer2: { email: "sourcer2@local.test", password: "localdev123" },
  // MVP seed admin keeps admin12345 unless web-seed ran with --reset-passwords (docs/web/DATA.md)
  admin: { email: "admin@local.test", password: process.env.E2E_ADMIN_PASSWORD ?? "admin12345" },
} as const;

export async function userId(email: string): Promise<string> {
  const { data, error } = await service().auth.admin.listUsers({ perPage: 200 });
  if (error) throw error;
  const u = data.users.find((x) => x.email === email);
  if (!u) throw new Error(`user ${email} missing: run pnpm exec tsx scripts/dev/web-seed.ts`);
  return u.id;
}

export async function login(page: Page, who: keyof typeof USERS): Promise<void> {
  const u = USERS[who];
  await page.goto("/#/login");
  await page.getByTestId("login-email").fill(u.email);
  await page.getByTestId("login-password").fill(u.password);
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("whoami")).toBeVisible();
}

/** Unique per run: portal IDs start with this prefix (cleanup deletes only these). */
export const RUN = `QAE${Date.now().toString(36).toUpperCase()}`;

export async function hotelsByPrefix(prefix = RUN) {
  const { data, error } = await service().from("hotels").select("*").like("portal_id", `${prefix}%`).order("portal_id");
  if (error) throw error;
  return data as { id: string; portal_id: string; name: string; status: string; owner_id: string | null; verdict: string | null }[];
}

/** Delete hotels created by this run (reels/clips/jobs/events cascade). */
export async function cleanup(prefix = RUN): Promise<void> {
  const { error } = await service().from("hotels").delete().like("portal_id", `${prefix}%`);
  if (error) throw error;
}

/** Insert an owned hotel directly (service key) for tests that do not need the pipeline. */
export async function insertHotel(portalId: string, name: string, ownerId: string): Promise<string> {
  const { data, error } = await service()
    .from("hotels")
    .insert({ portal_id: portalId, name, city: "Lisbon", country: "Portugal", owner_id: ownerId, status: "finding" })
    .select("id")
    .single();
  if (error) throw error;
  return (data as { id: string }).id;
}

export type MockCall = { kind: string; [k: string]: unknown };
/** Calls the in-page mock bridge received (VITE_BRIDGE=mock exposes it as window.__hsaMockBridge). */
export async function mockCalls(page: Page, kind?: string): Promise<MockCall[]> {
  return page.evaluate((k) => {
    const b = (window as unknown as { __hsaMockBridge?: { calls: { kind: string }[] } }).__hsaMockBridge;
    return JSON.parse(JSON.stringify((b?.calls ?? []).filter((c) => !k || c.kind === k)));
  }, kind);
}
