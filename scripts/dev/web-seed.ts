// Local dev seed for the browser app (local Supabase only).
//   pnpm exec tsx scripts/dev/web-seed.ts [--reset-passwords]
// 1. Creates auth users admin@local.test, sourcer1@local.test, sourcer2@local.test (password localdev123) via the
//    auth admin API. Existing users keep their password (the MVP admin keeps admin12345, which the MVP tests and
//    apps/web e2e use) unless --reset-passwords is given.
// 2. Applies supabase/seed_web.sql (profiles, app_meta row, app_secrets placeholder) with psql on the local DB.
// Keys come from `supabase status -o env` at run time; nothing is written to disk.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const { createLogger } = await import("../../packages/shared/src/logger");

const log = createLogger("web-seed");
const PASSWORD = "localdev123";
const USERS = ["admin@local.test", "sourcer1@local.test", "sourcer2@local.test"];
const resetPasswords = process.argv.includes("--reset-passwords");

const status = execFileSync("supabase", ["status", "-o", "env"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const env = (k: string) => status.match(new RegExp(`^${k}="?([^"\\n]*)"?$`, "m"))?.[1] ?? "";
const api = env("API_URL") || "http://127.0.0.1:55321";
const dbUrl = env("DB_URL") || "postgresql://postgres:postgres@127.0.0.1:55322/postgres";
const service = env("SERVICE_ROLE_KEY");
if (!service) throw new Error("SERVICE_ROLE_KEY not found in `supabase status -o env` (is the local stack running?)");
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(api)) throw new Error(`refusing to seed a non-local API: ${api}`);

const headers = { apikey: service, authorization: `Bearer ${service}`, "content-type": "application/json" };

async function listUsers(): Promise<{ id: string; email: string }[]> {
  const res = await fetch(`${api}/auth/v1/admin/users?per_page=1000`, { headers });
  if (!res.ok) throw new Error(`list users: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { users: { id: string; email: string }[] }).users;
}

const existing = new Map((await listUsers()).map((u) => [u.email, u.id]));
for (const email of USERS) {
  const id = existing.get(email);
  if (!id) {
    const res = await fetch(`${api}/auth/v1/admin/users`, {
      method: "POST", headers, body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
    });
    if (!res.ok) throw new Error(`create ${email}: ${res.status} ${await res.text()}`);
    log.info({ email }, "user created");
  } else if (resetPasswords) {
    const res = await fetch(`${api}/auth/v1/admin/users/${id}`, {
      method: "PUT", headers, body: JSON.stringify({ password: PASSWORD }),
    });
    if (!res.ok) throw new Error(`reset ${email}: ${res.status} ${await res.text()}`);
    log.info({ email }, "password reset");
  } else {
    log.info({ email }, "user exists, password unchanged");
  }
}

execFileSync("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-q", "-f", resolve("supabase/seed_web.sql")], { stdio: "inherit" });
log.info({ users: USERS.length }, "seed_web.sql applied");
