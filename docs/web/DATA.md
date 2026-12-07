# DATA.md — browser app database (W1.2)

Migrations (on top of the 8 MVP ones): `supabase/migrations/20261207000001_web_schema.sql`, `..._000002_web_rpcs.sql`, `..._000003_web_mvp_isolation.sql`, `..._000004_web_replace_reel_grant.sql`.
Types: `packages/shared/src/db-types.ts` (`supabase gen types typescript --local`). RLS tests: `tests/integration/web-rls.test.ts`.

Local setup: `supabase migration up --local` then `pnpm exec tsx scripts/dev/web-seed.ts` (users, profiles, `app_meta`, `app_secrets` placeholder; idempotent).

| user | password | role |
|---|---|---|
| `admin@local.test` | `localdev123` if created by web-seed; **`admin12345` if it came from the MVP `seed.sql`** (kept so MVP tests/e2e still work; `--reset-passwords` switches it to `localdev123` and breaks those) | admin |
| `sourcer1@local.test` | `localdev123` | sourcer |
| `sourcer2@local.test` | `localdev123` | sourcer |

## Tables (new / changed)

| table / column | notes |
|---|---|
| `profiles(user_id pk -> auth.users, display_name, role admin\|reviewer\|sourcer, active default true, created_at)` | Trigger `on_auth_user_created` adds a profile for every new auth user: **inactive sourcer** (admin activates in Team); the very first user of a project (no admin yet) becomes **active admin** (bootstrap). Existing users at migration time: oldest = admin, rest inactive. |
| `hotels.owner_id uuid null -> auth.users` | No default. Web import sets it. Owned hotels are never claimed by the MVP worker (`claim_job` skips them). |
| `reels.raw_local bool default false` | raw reel on the owner's disk. Reset to false by `web_assign_hotel`. |
| `clips.local_name`, `clips.sha256`, `clips.poster_b64` (check <= 60 000 chars), `clips.reject_code` (added), `clips.size_bytes` (already existed) | clip lives on the owner's disk. |
| `workers(id, user_id default auth.uid(), browser, ext_version, app_version, last_seen, ig_status ok\|logged_out\|challenge\|rate_limited\|unknown default unknown, ig_paused_until, requests_day, requests_today, daily_budget default 300, created_at)` | one row per browser session; the client generates `id` (uuid, keep it in localStorage) and registers via `web_worker_heartbeat`. In realtime publication. |
| `app_secrets(name pk, value, updated_at)` | `anthropic_api_key`. Read: active team members. Write: admin. |
| `app_meta(id=1, min_ext_version, latest_ext_version, ext_download_url, min_app_version)` | read: any signed-in user. |
| `events.user_id uuid default auth.uid()` | set automatically from the JWT (also inside RPCs). |
| view `user_costs(user_id, day, llm_calls, cost_usd)` | llm_call events per user per UTC day. |
| view `hotel_summary` | + `owner_id` (last column). |
| view `clips_current` | re-expanded: includes `local_name`, `size_bytes`, `sha256`, `poster_b64`, `reject_code`. |

Helpers (security definer, granted to authenticated): `is_team_member()`, `is_admin()`, `owns_hotel(hotel_id)` (= admin, or active member and `owner_id = auth.uid()`), `job_runner_for(type)`.

## RLS matrix

`T` = active team member (any role), `O` = owner of the row's hotel (active member), `A` = admin. Inactive users / users without profile: only their own profile row and `app_meta`. **anon: no table privileges at all** (`revoke all ... from anon`, also default privileges), no web_* execute.

| table | select | insert | update | delete |
|---|---|---|---|---|
| hotels | T | T with `owner_id = self` | O (cannot change owner_id) | A |
| reels, clips | T | O | O | A |
| jobs | T | A (others via RPC) | A (others via RPC) | A |
| events | T | T with `user_id = self` and (`hotel_id` null or O) | A | A |
| profiles | T, or own row | A | A | A |
| workers | T | own (`user_id = self`) | own | A |
| app_secrets | T | A | A | A |
| app_meta | any authenticated | A | A | A |
| runners (MVP) | A | A | A | A |
| views (`hotel_summary`, `hotel_costs`, `user_costs`, `clips_current`) | security_invoker -> same as underlying tables | | | |

service_role bypasses RLS (MVP worker, tests). MVP RPCs still granted to authenticated — `enqueue_job`, `retry_job`, `apply_qc_action` — now raise `42501` for non-admins (the web_* wrappers mark their own transaction trusted).

## RPCs (all `security definer`, `search_path = public`, execute granted to `authenticated` only)

Errors: `42501` not allowed (HTTP 403), `P0002` not found, `22023` bad argument, `HS409` conflict. Every web_* call requires an **active** profile.

| RPC | returns | rules |
|---|---|---|
| `web_import_hotels(p_rows jsonb)` | `{inserted, skipped, hotelIds, skippedPortalIds}` | rows `[{portalId, name, city?, country?, igHint?}]`, max 2000; owner = caller; existing `portal_id` skipped; new hotel status `finding` + `find_account` job (dedupe `find_account:{hotelId}`) |
| `web_enqueue_job(p_type, p_payload, p_dedupe_key default null, p_not_before default null)` | jobs row | `payload.hotelId` required, owner or admin; runner from `job_runner_for`; same dedupe semantics as `enqueue_job` |
| `web_claim_job(p_worker uuid, p_types text[])` | setof jobs (0/1) | caller's worker; oldest due queued job of hotels **owned by the caller** with type in `p_types`; skips `list_reels`/`download_reel` while any of the caller's workers has `ig_paused_until > now()`; `locked_by = p_worker::text` |
| `web_complete_job(p_id, p_worker)` | setof jobs (0/1) | = `complete_job` (+ `check_hotel_complete`); no row if this worker no longer holds it |
| `web_fail_job(p_id, p_worker, p_error, p_retry_delay_seconds default 30, p_retry default true, p_permanent default false, p_keep_attempt default false)` | setof jobs (0/1) | = `fail_job`; `p_permanent` or `p_retry=false` -> failed now (slot-level jobs log `slot_unfilled` + `check_hotel_complete`); `p_keep_attempt` (added) -> requeue without using an attempt (IG breaker/budget) |
| `web_touch_job(p_id, p_worker)` | boolean | = `touch_job` (lease heartbeat, call every 30 s) |
| `web_retry_job(p_id)` (added) | jobs row | = `retry_job` (failed/done -> queued, attempts 0), owner or admin |
| `web_requeue_stale(p_timeout default '2 minutes')` | int | = `requeue_stale_jobs` for the caller's hotels only |
| `web_apply_qc_action(p_clip_id, p_action approve\|needs_editing\|reject, p_rating, p_remark, p_reject_code)` | `{clip, enqueued_job_id}` | = `apply_qc_action`, **hotel owner or admin only** (reviewers cannot QC others' hotels in v1); file present = `local_name` or `storage_path`; reject stores `clips.reject_code`, discards the reel with reason `qc_reject:{code}` and picks the next reel: `inspect_and_cut` if `raw_local`, else `download_reel` |
| `web_replace_clip_reel(p_clip_id, p_reason default 'qc_reject')` | uuid (next job id) or null | owner or admin; pipeline auto-reject (inspector). Rejects the clip if pending/needs_editing, discards its reel, picks the next same-category reel: `inspect_and_cut` if `raw_local` else `download_reel` (version + 1); no candidate -> `slot_unfilled` event + `check_hotel_complete` (returns the export job id, if any) |
| `web_worker_heartbeat(p_worker, p_browser, p_ext_version, p_app_version, p_ig_status)` | workers row | upsert own row (null args keep values); a new worker inherits the caller's active IG pause; another user's worker id -> 42501 |
| `web_ig_take_budget(p_worker, p_n default 1)` | boolean | per user per UTC day across all their workers; limit = `p_worker`'s `daily_budget`; false when `used + p_n > limit` |
| `web_ig_pause(p_until, p_status)` | void | sets `ig_paused_until` (null when `p_until` is null or past) and `ig_status` on all the caller's workers; event `ig_paused`/`ig_resumed`. **Resume with `p_until: null`** (a client "now" can be ahead of the DB clock) |
| `web_assign_hotel(p_hotel_id, p_owner)` | void | admin only; `p_owner` must be an active member; sets owner, `raw_local=false` on reels, running jobs -> queued (attempt not consumed); event `hotel_assigned` |

### Examples (supabase-js, user session)

```ts
const workerId = localStorage.workerId ??= crypto.randomUUID();
await db.rpc("web_worker_heartbeat", { p_worker: workerId, p_browser: "chrome", p_ext_version: "0.1.0", p_app_version: "0.1.0", p_ig_status: "ok" });
const { data } = await db.rpc("web_import_hotels", { p_rows: [{ portalId: "H007", name: "Hotel", city: "Al Ain", country: "UAE", igHint: "@x" }] });
const { data: job } = await db.rpc("web_claim_job", { p_worker: workerId, p_types: ["find_account", "scout_reels"] }).maybeSingle();
await db.rpc("web_touch_job", { p_id: job.id, p_worker: workerId });
await db.rpc("web_complete_job", { p_id: job.id, p_worker: workerId });
await db.rpc("web_fail_job", { p_id: job.id, p_worker: workerId, p_error: "IG_CHALLENGE", p_retry_delay_seconds: 10800, p_keep_attempt: true });
if (!(await db.rpc("web_ig_take_budget", { p_worker: workerId, p_n: 1 })).data) { /* budget exhausted: requeue, stop IG */ }
await db.rpc("web_ig_pause", { p_until: new Date(Date.now() + 3 * 3600e3).toISOString(), p_status: "challenge" });
await db.rpc("web_apply_qc_action", { p_clip_id, p_action: "reject", p_rating: 2, p_remark: "", p_reject_code: "on_screen_text" });
const { data: key } = await db.from("app_secrets").select("value").eq("name", "anthropic_api_key").single();
```

## Notes
- MVP and web share one DB: MVP worker handles unowned hotels, browsers handle owned ones. MVP `requeue_stale_jobs` still runs globally (same 2 min heartbeat rule; web workers heartbeat via `web_touch_job`).
- `check_hotel_complete` / `replace_clip_reel` still enqueue with MVP runner values; runner is irrelevant for web claims.
- After a `supabase db reset` the MVP seed admin becomes the bootstrap admin via the trigger; run web-seed again for the sourcers.
