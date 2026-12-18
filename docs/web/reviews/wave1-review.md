# Wave 1 review (REV) — commit 24aa821

Scope: `git diff 4361a55 24aa821` (132 files): Supabase web migrations, `apps/extension`, `apps/webapp`, `packages/media-web`, `packages/ig-bridge`.
Read-only review. File:line refers to the file **at commit 24aa821**. DB facts were checked against the local stack (all 12 migrations applied), using read-only queries plus two **rolled-back** transactions for the critical finding.

Checks: `pnpm -r typecheck` green, `pnpm lint` green. These ran on the working tree, which includes uncommitted QA/OPS edits.

## Summary

| severity | count |
|---|---|
| critical | 1 |
| high | 1 |
| medium | 5 |
| low | 12 |

---

## Critical

### C1. `hsa.trusted` bypass: a sourcer can chain mutations over pg_graphql and call the admin-only MVP RPCs on any hotel
- `supabase/migrations/20261207000002_web_rpcs.sql:10-23`: `require_admin_or_trusted()` passes when `current_setting('hsa.trusted') = 'on'`. `web_trust()` sets that value with `set_config(..., true)`, so it stays set **until the end of the transaction**, not just until the end of the web_* function.
- These functions call `web_trust()` and leave the flag on: `web_import_hotels` (:141, works with `p_rows = []`), `web_enqueue_job` (:181), `web_complete_job` (:237), `web_fail_job` (:251), `web_retry_job` (:278), `web_apply_qc_action` (:360) and `web_replace_clip_reel` (`..._000004:14`).
- `enqueue_job`, `retry_job` and `apply_qc_action` are still granted to `authenticated` (`:531-533`). The `pg_graphql` extension (1.5.11) is installed, and the GraphQL schema for `authenticated` exposes all of them as mutations, together with every web_* function. Several mutation fields in one GraphQL request run in **one transaction**.
- Verified locally as `sourcer1` (rolled back):
  - `mutation { retry_job(p_id: "...") { id } }` returns `admin only`.
  - `mutation { web_import_hotels(p_rows: "[]") retry_job(p_id: "...") { id } }` gets past the guard and returns `job ... not found or not retryable`.
- Impact: any active sourcer can
  - approve or reject **other users'** clips (`apply_qc_action`),
  - enqueue any job type with any payload on any hotel, including unowned MVP hotels, which the service-role MVP worker would then run (`enqueue_job`),
  - retry any job (`retry_job`).
  This defeats the ownership model in DATA.md.
- Fix (do both):
  1. Drop the GUC mechanism. Move the bodies into internal functions (`_enqueue_job`, `_retry_job`, `_apply_qc_action`) that are revoked from `public, anon, authenticated`. The web_* wrappers and `check_hotel_complete`/`replace_clip_reel` call those. The `authenticated`-granted MVP entry points become strictly `is_admin()`, or are revoked from `authenticated` altogether. If a flag is kept, reset it before every return and also check `auth.role()` again. That is fragile, so the first option is preferred.
  2. If GraphQL is not used, turn it off: `drop extension pg_graphql`, or `revoke usage on schema graphql_public from anon, authenticated`. On the hosted project, also check that GraphQL is disabled in the dashboard. Add an integration test that sends the chained mutation above and expects `42501`.

## High

### H1. Dedupe-key squatting through `web_enqueue_job`: a sourcer can silently block other users' pipeline steps
- `20261207000002_web_rpcs.sql:167-183`: ownership is checked only on `payload.hotelId`. `p_dedupe_key` is free text, and `jobs.dedupe_key` is **globally unique** (`20261206000001_schema.sql:117`). `enqueue_job` (`:55-59`) returns the *existing* row when the key conflicts.
- Hotel, clip and reel ids are visible to every team member. An attacker can create jobs on their own hotel with keys such as:
  - `revise_clip:<victimClipId>`
  - `download_reel:<victimReelId>`
  - `inspect_and_cut:<reel>:<slot>:<v>`
  - `export:<victimHotel>:<n>`
  - `find_account:<victimHotel>`
  When the victim's QC action or replacement later enqueues that key, it gets the attacker's job back and the victim's step never runs. Nothing shows an error.
- It also works without malice: `payload` fields other than `hotelId` (`clipId`, `reelId`) are not checked against that hotel.
- Fix: in `web_enqueue_job`, either compute the dedupe key on the server, or require it to contain `v_hotel::text`, or namespace it as `v_hotel || ':' || p_dedupe_key`. Better still, make the uniqueness `(hotel_id, dedupe_key)`. Validate that `payload.clipId` / `reelId` belong to `v_hotel`. Allow only web job types.

## Medium

### M1. Storage read policy lets any authenticated user read storage, including inactive or deactivated ones
- `20261206000003_storage_realtime.sql:7-8`: `"hsa authenticated read"` allows `bucket_id in ('raw','clips','frames')` to **any** `authenticated` user, with no `is_team_member()` check.
- Every new auth user gets an inactive profile (`..._000001:26-36`), and a removed team member keeps their auth account. Both can still list and download MVP clips and raw reels.
- Hosted Supabase has email signup **on** by default. `enable_signup = false` in `supabase/config.toml:165` applies only to local.
- Fix:
  - Change the policy to `using (bucket_id in (...) and public.is_team_member())`.
  - Make "disable signups" part of the OPS hosted-setup checklist.
  - In `handle_new_user` (`:30`), bootstrap the admin only when there are no profiles at all, not when there is "no admin". Today, demoting the only admin turns the next invitee into admin.

### M2. Extension trusts `http://localhost:3200/3201` in every build, including release builds
- `apps/extension/build.mjs:19` and `src/config.ts:7`: the localhost origins are always added to `externally_connectable` and to the allow-list.
- Any page served on localhost:3200 can drive the bridge. That includes another local project's dev server or a malicious npm dev dependency. Through the bridge it can:
  - use the user's Instagram session (search, profile, list reels: account ban risk),
  - read clips (`clip.read`),
  - write into the chosen folder (`hotel.export`),
  - delete `raw/{hotelId}` (`hotel.cleanupRaw`).
- Fix: include the localhost origins only when `--dev` is passed, or with `EXT_ALLOW_LOCALHOST=1`. Release builds should contain only `EXT_PAGES_ORIGIN`.

### M3. IG daily budget undercounts real Instagram requests
- `apps/webapp/src/pipeline/bridge-call.ts:59-60`: each `igCall` takes **1** unit. But one call can make several Instagram requests:
  - `ig.listReels` with limit 60 (`handlers/find_account.ts:69`) does about 7: the profile request plus up to `ceil(60/12)+2` clips pages, then a navigation and grid scroll as fallback (`apps/extension/src/ig/controller.ts:181-211`).
  - `ig.search` does 2 when it falls back (`:142-153`).
  - `ig.profile` does 2 when it falls back (`:158-170`).
  - `reel.download` does 1–2 (`:217-229`).
- So a budget of 300 can mean well over 1000 IG requests per day, which weakens the pace and ban protection in plan section 5.
- Fix: have the extension return `igRequests` in each result. Or take `n = ceil(limit/12)+1` before `ig.listReels` and settle the difference afterwards. Also, `reel.download` with `alreadyPresent` should not take a unit (already noted in HANDOFF).

### M4. Re-export leaves stale files in the delivery folder
- `apps/extension/src/offscreen/offscreen.ts:161-175`: export only writes and overwrites `export/{folderName}/...`. Files from an earlier export are never removed.
- If a hotel is exported with 8 Rooms clips and later re-exported with 6, `..._rooms_07.mp4` and `..._rooms_08.mp4` stay in the folder. They are not listed in `submission.csv`, but a client receiving the folder can still see them.
- Fix: write to `export/.tmp-{folderName}` and swap it in. Or delete the files in `export/{folderName}` that are not in `req.files`, plus `submission.csv`, before writing. Only `.mp4` files and `submission.csv` should be deleted.

### M5. A lost job lease does not stop the handler, so a job can be processed twice
- `apps/webapp/src/pipeline/loop.ts:209-216`: when `web_touch_job` returns `false`, the loop only logs a warning. The handler keeps running and keeps writing (clip rows, reels, new enqueues).
- Leases are lost when:
  - the user's `web_requeue_stale` runs (2 min),
  - the MVP's global `requeue_stale_jobs` runs (service role, 2 min),
  - Chrome throttles timers in a hidden tab to about once a minute, or the machine sleeps.
  Another of the user's browsers then re-claims the job. `web_complete_job` correctly returns no row (`:235-238`), but the side effects are already done twice.
- Fix: when `touch` returns `false`, abort the handler through an `AbortSignal` in `JobCtx`, and check the signal between steps and before DB writes. Consider a stale timeout longer than 2 min for web jobs (encodes on slow machines), or touch from the extension side.

## Low

- **L1. `app_secrets` (Anthropic key) is readable by every active member, including reviewers.** `20261207000001_web_schema.sql:142`. This matches plan section 5 (option B). Make sure the hosted key has a monthly spend cap, and consider limiting reads to `role in ('admin','sourcer')`.
- **L2. Workers can raise their own IG budget.** The `workers` `own_update` policy (`..._000001:165-166`) lets a user edit their own `daily_budget`, `requests_today`, `requests_day` and `ig_paused_until` directly, which bypasses `web_ig_take_budget` and the breaker. Fix: revoke `update` on those columns from `authenticated`, either with `revoke update (daily_budget, requests_today, requests_day, ig_paused_until) on workers from authenticated` or by allowing only `browser`/`versions`. Only the RPCs should change them.
- **L3. Forged `events` rows.** `events` `owner_insert` (`..._000001:159-160`) lets a member insert any `kind`/`data` row with `hotel_id` null, for example fake `llm_call` costs or `hotel_assigned` rows, and these appear in `user_costs` and the Team screens. Fix: restrict `kind` for client inserts (`client_log`, job event kinds), or write `llm_call` through an RPC.
- **L4. `web_replace_clip_reel` does not check the clip's state.** At `..._000004:15-38` it discards the reel and enqueues a replacement even if the clip is already `approved`/`rejected` or not the current version. A second call (pipeline retry) creates a duplicate replacement for the slot. Fix: return early unless the clip is the current version and in `pending`/`needs_editing`.
- **L5. `web_requeue_stale(p_timeout)` takes any interval from the client.** At `:283`, `'0 s'` requeues the user's own running jobs at once. Only that user is affected. Fix: clamp it to at least 2 minutes. Also, requeueing after a tab close keeps the claim's attempt increment, so three tab closes during one job mark it failed (`:290`).
- **L6. The server breaker doesn't cover `find_account`.** `web_claim_job` pauses only `list_reels`/`download_reel` (`:205`), but the client treats `find_account` as an IG type too (`pipeline/breaker.ts:11`). It is consistent today because the client filters, but the server rule should include `find_account`.
- **L7. `ig.coverSheet.coverUrl` is an unrestricted string.** In `packages/ig-bridge/src/protocol.ts:82` the offscreen document fetches any URL (`offscreen.ts:103`). With `credentials: "omit"` this is limited, but an allowed origin could still make the extension fetch intranet or localhost images and get them back inside the sheet. Fix: allow only `https://` URLs on `*.cdninstagram.com` / `*.fbcdn.net` (also in the extension, before fetching), and apply the same check to `downloadRaw` URLs.
- **L8. Instagram tab check uses a string prefix.** `existingTab()` uses `t.url?.startsWith(IG_ORIGIN)` (`apps/extension/src/ig/controller.ts:59`), which also matches `https://www.instagram.com.evil.example`. Injection there fails anyway (no host permission), but compare `new URL(url).origin === IG_ORIGIN`.
- **L9. Poster renders any `data:` URL.** The poster `<img>` uses `poster_b64` as-is when it starts with `data:` (`apps/webapp/src/components/clip-card.tsx:33`). An owner can store any `data:` type, such as SVG. An `<img>` does not run scripts and CSP blocks scripts, so the risk is cosmetic or tracking only. Fix: always use `data:image/jpeg;base64,` + a value that matches `^[A-Za-z0-9+/=]+$`, plus a DB check constraint on that charset.
- **L10. CSV formula injection.** `submissionCsv` uses `Papa.unparse` without `escapeFormulae` (`apps/webapp/src/pipeline/export-naming.ts:68`). A hotel name or city starting with `= + - @` ends up raw in `submission.csv`, which the client is likely to open in Excel. Fix: `Papa.unparse(..., { newline: "\n", escapeFormulae: true })`.
- **L11. Log redaction only checks keys.** It works for the field names actually used: the key is never logged, and `apiKey` is matched by `Key$`. But the webapp `redact()` (`apps/webapp/src/lib/log.ts:21-30`) has no string-level scrubbing (unlike the extension), and objects nested more than 5 levels deep are returned raw (`:22`). warn/error entries are uploaded to the team-readable `events` table. Fix: add a string rule for `sk-ant-[A-Za-z0-9_-]+` and `Bearer \S+`, and redact rather than pass through when the depth limit is hit.
- **L12. CSP gaps.**
  - It is delivered by a `<meta>` tag (`apps/webapp/vite.config.ts:25`), so `frame-ancestors` can't be set, and on GitHub Pages the app can be framed (clickjacking QC buttons). Add a frame-busting check (`if (top !== self)` then stop rendering), or host behind headers later.
  - The exported filename trims to 80 characters after stripping trailing dots (`export-naming.ts:20-22`), so a name can end in `.` or space, which is a problem on Windows. Trim again after `slice`.

## Verified OK
- **RLS and grants**
  - RLS is enabled on all 10 public tables, including the new `profiles`, `workers`, `app_secrets` and `app_meta`.
  - `anon` has no table privileges, also through default privileges. All views are `security_invoker=true` and revoked from anon.
  - No public function is executable by `anon`. Helper functions (`web_trust`, `require_admin_or_trusted`, `web_require_*`, `handle_new_user`, `log_job_event`, and the MVP `claim_job`/`complete_job`/`fail_job`/`touch_job`/`requeue_stale_jobs`/`check_hotel_complete`/`replace_clip_reel`) cannot be executed by `authenticated`. The `PUBLIC` default grant is revoked everywhere.
  - Every `security definer` function sets `search_path=public`, and all are owned by `postgres`.
- **No self-escalation through tables**
  - `profiles` can be written only by admins, so a sourcer cannot change their own `role` or `active`.
  - `hotels.owner_update` has `with check owner_id = auth.uid()`, so an owner cannot give a hotel away or set it to null. Only the admin RPC `web_assign_hotel` can.
  - `jobs` can be written only by admins; everyone else goes through the RPCs.
  - `reels`/`clips` writes are checked with `owns_hotel()` on the new row, so a row cannot be moved to someone else's hotel.
- **web_* RPC ownership (direct PostgREST calls)**
  - claim, complete, fail, touch and retry check the worker's owner and `owns_hotel`.
  - `web_claim_job` uses `for update skip locked`, so the same job cannot be claimed twice.
  - `web_worker_heartbeat` refuses another user's worker id.
  - `web_ig_take_budget` is serialized per user with an advisory lock.
- **Realtime** publication includes `workers`, `clips` (with `poster_b64`) and `jobs`. Postgres changes respect RLS, so inactive users get nothing.
- **Extension guard**
  - `sender.origin` is matched exactly against the allow-list (`background.ts:101`), and every message is checked with `BridgeRequest.safeParse` (`:105`).
  - The offscreen listener requires `sender.id === chrome.runtime.id` and the target tag (`offscreen.ts:202`).
  - No content scripts are declared. Injected functions run in the ISOLATED world and receive only paths and form bodies, so nothing from the user or the app is exposed to the Instagram page, and the page cannot reach `chrome.runtime`.
  - CSP is `script-src 'self' 'wasm-unsafe-eval'`, with no eval or remote code (mediabunny worker is a local file).
  - Permissions are `offscreen`, `scripting` and `storage`. Host permissions are Instagram plus its CDNs. Portal access is an optional permission requested per origin from the settings page, which requires https.
- **Path traversal is not possible**
  - `hotelId`/`clipId` are `z.uuid()` and `code` matches `[A-Za-z0-9_-]{1,64}`.
  - `LocalName` (`folderName`, `files.from/to`, `localName`) excludes `/` and `\` and rejects `..`.
  - The File System Access API rejects `/`, `\`, `.` and `..` in entry names anyway, so writes stay inside the chosen folder.
  - `clip.read` reads only under `clips/{hotelId}/`, and chunk length is capped at 2 MiB in the protocol.
- **Web app**
  - No service key; only the anon key, via `VITE_SUPABASE_ANON_KEY`.
  - The Anthropic key is read after login and held only in the module-level `config` (`pipeline/llm.ts:57-63`). It is never put in localStorage (which holds only `hsa-worker-id`) and never logged.
  - No `dangerouslySetInnerHTML`. Captions, remarks and bios are rendered as React text.
  - Instagram handle links are built from a fixed `https://www.instagram.com/` prefix. React 19 plus CSP without `unsafe-inline` blocks `javascript:` hrefs.
  - The production CSP has `script-src 'self'` and limits `connect-src` to Supabase and `api.anthropic.com`.
- **`clip.read` chunking** loops until `done`, guards at 64 chunks (128 MB, well above the 10 MB clip cap), and revokes evicted Blob URLs. Minor: an evicted URL can still be in use by a mounted `<video>`.
- **Export naming**: the portal ID is unique, so folder names are unique. `NN` restarts per category and is unique within a hotel. All names pass `LocalName`.
- **Secrets in the repo**
  - No keys, JWTs, `sk-ant` strings or private keys in the commit. The `efg=eyJ...` match in a test fixture is an Instagram CDN parameter, not a secret. `manifest.key.pub` is a public key (fine to commit).
  - `apps/extension/.keys/`, `apps/*/dist/` and `.env.local` are git-ignored (checked with `git check-ignore`).
  - `seed_web.sql` stores only the `replay-mode` placeholder.
- **Checks**: `pnpm -r typecheck` and `pnpm lint` are green.

---

## Resolution (ARC SEC-FIX, 2026-12-07)

Migration `supabase/migrations/20261207000010_web_security_fixes.sql`; tests `tests/integration/web-security.test.ts`. DB findings only; app/extension findings belong to QA/EXT/FE.

| finding | status | fix |
|---|---|---|
| C1 trust bypass | **fixed** | `hsa.trusted`, `web_trust()`, `require_admin_or_trusted()` dropped. Shared logic in `_enqueue_job_core`, `_retry_job_core`, `_replace_clip_reel_core`, `_web_replace_clip_reel_core` (execute revoked from public/anon/authenticated/service_role; owned by postgres; called only from security definer RPCs). `enqueue_job`, `retry_job`, `apply_qc_action` (MVP dashboard) and `replace_clip_reel` require active admin for JWT callers (`_require_admin_caller`); `claim_job`, `complete_job`, `fail_job`, `touch_job`, `requeue_stale_jobs`, `pause_runner_jobs`, `check_hotel_complete`, `replace_clip_reel` revoked from authenticated. `pg_graphql` dropped; `/graphql/v1` answers "not enabled". Tested: sourcer 42501 on every MVP RPC; GraphQL chain errors; raw SQL `set role authenticated` + `web_import_hotels('[]')` + `retry_job` in one transaction -> "admin only"; cores -> permission denied. Hosted step documented in DATA.md. |
| H1 dedupe squatting | **fixed** | Global `unique(dedupe_key)` replaced by partial unique index `(hotel_id, dedupe_key) nulls not distinct where dedupe_key is not null`; `web_enqueue_job` rejects `payload.clipId`/`reelId` not belonging to `payload.hotelId` (42501). Job types are limited by the existing check constraint. Web pipeline dedupe keeps working (same hotel + key returns the existing job). |
| M1 storage read | **fixed (DB)** | Policy `"hsa team read"` requires `is_team_member()`. `handle_new_user` bootstraps admin only when no profile exists. Disabling sign-ups on hosted: documented in DATA.md for OPS. |
| M2 extension localhost | n/a (EXT) | |
| M3 IG budget undercount | n/a (app/EXT) | |
| M4 stale export files | n/a (EXT) | |
| M5 lost lease | n/a (app) | |
| L1 app_secrets | **fixed** | read only by active admin/sourcer (`has_pipeline_role()`). |
| L2 worker budget | **fixed** | column privileges: users may insert `id, user_id, browser, ext_version, app_version, ig_status` and update `browser, ext_version, app_version, ig_status, last_seen` only. |
| L3 forged events | **fixed** | client inserts limited to `user_id = auth.uid()` and kinds `client_log` (hotel null or owned) or `llm_call`, `hotel_status`, `clip_created`, `reels_listed`, `reel_downloaded`, `hotel_exported`, `export_done` (owned hotel required). The pipeline itself writes those kinds, so `llm_call` on an owned hotel can still be written by its owner (only affects their own cost rows). |
| L4 replace state | **fixed** | `web_replace_clip_reel` returns null without changes unless the clip is the current version and `pending`/`needs_editing`. |
| L5 requeue timeout | **fixed** (clamp) | clamped to >= 1 minute. Attempt increment on requeue after tab close: deferred (same as MVP semantics). |
| L6 breaker find_account | **fixed** | server pause also skips `find_account`. |
| L7-L12 | n/a (app/EXT) | |

## Resolution (app + extension SEC-FIX, 2026-12-10)

| finding | status | fix |
|---|---|---|
| M2 extension localhost | **fixed** | `build.mjs`: localhost:3200/3201 trusted only with `--dev` or `EXT_DEV_ORIGINS=1`; release builds trust only `EXT_PAGES_ORIGIN` + `EXT_EXTRA_ORIGINS` (no origin -> warning, no `externally_connectable`). CI/e2e build with `--dev`. |
| M3 IG budget undercount | **fixed** | `pipeline/bridge-call.ts` `igCost()`: listReels = ceil(limit/12)+1, search/profile 1, download 1 (0 when raw is local; charged afterwards if the extension still fetched). |
| M4 stale export files | **fixed** | offscreen `hotel.export` removes `.mp4` files in the export folder that are not in the new export (`lib/export-clean.ts` `staleExportFiles`). |
| M5 lost lease | **fixed** | loop aborts the handler's `AbortSignal` when `web_touch_job` returns false; DB client proxy refuses new queries, bridge/LLM calls throw `LeaseLostError`; the loop neither completes nor fails the job. |
| L7 cover/raw URL | **fixed** | `isIgCdnUrl()` (https, no port/credentials, `*.cdninstagram.com` / `*.fbcdn.net`) before every cover and raw fetch. |
| L8 IG tab prefix | **fixed** | `isIgUrl()` exact origin by URL parsing. |
| L9 poster data URL | **fixed** | `posterSrc()` builds `data:image/jpeg;base64,` only from a base64-charset value. DB (ARC, 2026-12-10): migration `20261210000002_poster_b64_check.sql` replaces `clips_poster_b64_check` with length <= 60 000 **and** strict base64 (charset + padding, `''` allowed); existing rows: `data:image/jpeg;base64,` prefix stripped, anything else invalid set to null. Test: `web-security.test.ts` "L9". |
| L10 CSV formulas | **fixed** | `Papa.unparse(..., { escapeFormulae: true })`. |
| L11 log redaction | **fixed** | string scrubbing of `sk-ant-…`, `Bearer …`, JWTs; deep objects redacted instead of passed through. |
| L12 framing + filenames | **fixed** | frame-buster in `main.tsx` (no render inside a frame); `sanitizeName` trims `.`/space again after truncation. |

Tests: `apps/webapp/test/sec-fix.test.ts`, `apps/extension/test/sec.test.ts`.
