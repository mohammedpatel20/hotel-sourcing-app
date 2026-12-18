// W6.2 LLM cost report (read-only): cost per hotel, per user, per agent/model, avg per exported hotel, and hotels
// over the per-hotel limit (default USD 0.50). Reads `events` (kind llm_call), `hotels`, `profiles` via PostgREST GET.
//
//   Local:   set -a; eval "$(supabase status -o env)"; set +a; pnpm exec tsx scripts/ops/cost-report.ts
//            (uses API_URL + SERVICE_ROLE_KEY from the local stack)
//   Hosted:  SUPABASE_URL=https://<ref>.supabase.co SUPABASE_KEY=<anon key> HSA_EMAIL=<admin email> \
//            HSA_PASSWORD=<admin password> pnpm exec tsx scripts/ops/cost-report.ts
//            (signs in as an active team member; RLS lets members read events/hotels/profiles. No service key needed.)
//   Options: --since YYYY-MM-DD   only events from that UTC day on
//            --threshold 0.5      per-hotel limit in USD
//            --hotels N           rows in the per-hotel table (default 50)
//            --json               machine-readable output
//            --fail-over          exit 2 when any hotel is over the limit
// Exit code 0 always (2 only with --fail-over when a hotel is over the limit). Never writes anything.
import { aggregate, formatReport, type HotelRow, type LlmEvent, type ProfileRow } from "./cost-report-core";

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const url = (process.env.SUPABASE_URL ?? process.env.API_URL ?? "").replace(/\/+$/, "");
const key = process.env.SUPABASE_KEY ?? process.env.SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const since = arg("--since");
const threshold = Number(arg("--threshold") ?? "0.5");
const hotelLimit = Number(arg("--hotels") ?? "50");
if (!url || !key) {
  process.stderr.write("Set SUPABASE_URL + SUPABASE_KEY (or API_URL + SERVICE_ROLE_KEY from `supabase status -o env`). See header of this file.\n");
  process.exit(1);
}
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) throw new Error("--since must be YYYY-MM-DD");
if (!Number.isFinite(threshold) || threshold < 0) throw new Error("--threshold must be a number >= 0");

async function bearer(): Promise<string> {
  const email = process.env.HSA_EMAIL, password = process.env.HSA_PASSWORD;
  if (!email || !password) return key;
  const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

/** GET all rows of a PostgREST query, 1000 per page (hosted caps responses at 1000 rows). */
async function getAll<T>(token: string, path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      headers: { apikey: key, authorization: `Bearer ${token}`, "range-unit": "items", range: `${from}-${from + 999}` },
    });
    if (!res.ok) {
      const hint = res.status === 401 ? " (anon key without HSA_EMAIL/HSA_PASSWORD sees nothing; sign in or use the service key locally)" : "";
      process.stderr.write(`GET ${path.split("?")[0]}: ${res.status} ${await res.text()}${hint}\n`);
      process.exit(1);
    }
    const page = (await res.json()) as T[];
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

const token = await bearer();
const evFilter = `kind=eq.llm_call${since ? `&created_at=gte.${since}T00:00:00Z` : ""}`;
const [events, hotels, profiles] = await Promise.all([
  getAll<LlmEvent>(token, `events?select=hotel_id,user_id,created_at,data&${evFilter}&order=id`),
  getAll<HotelRow>(token, "hotels?select=id,portal_id,name,status,owner_id&order=id"),
  getAll<ProfileRow>(token, "profiles?select=user_id,display_name&order=user_id"),
]);
if (events.length === 0 && hotels.length === 0) {
  process.stderr.write("No rows visible: wrong key, or the signed-in user is not an active team member (anon sees nothing).\n");
}
const report = aggregate(events, hotels, profiles, threshold);
const source = new URL(url).host;
process.stdout.write(argv.includes("--json") ? JSON.stringify({ source, since: since ?? null, ...report }, null, 2) + "\n"
  : formatReport(report, { hotelLimit, source, since }) + "\n");
if (argv.includes("--fail-over") && report.overThreshold.length > 0) process.exit(2);
