# API.md (frozen contract after Phase 1)

Next.js App Router route handlers in `apps/web/app/api/**` (BE owns), consumed by FE. All schema names are exports of `@hsa/shared/schemas`. Handlers parse input with the request schema and should `Schema.parse` their output in dev/test.

## Conventions
- **Auth:** Supabase session cookie (`@supabase/ssr`). No session -> `401 ApiError{code:"unauthorized"}`. Handlers use the session client (RLS role `authenticated` = admin, full access to tables/views). `authenticated` may execute only `enqueue_job`, `retry_job`, `apply_qc_action`; worker RPCs are service-role only (migration 000006). Service role only where noted.
- **Casing:** DB rows are returned as-is in snake_case (`HotelRow`, `ClipRow`, ...). Request bodies, query params and response wrappers are camelCase.
- **Errors:** every non-2xx body is `ApiError` = `{ error: { code: "bad_request"|"unauthorized"|"not_found"|"conflict"|"internal", message, details? } }`. Zod failures -> `400 bad_request` with `details = zodError.issues`.
- **Clips shown** are current versions (view `clips_current`: highest `version` per hotel/category/slot). Older versions appear only in `history`.
- **Signed URLs** are created server-side (Storage buckets are private), TTL 3600 s. `fileName` = `clipFileName(portal_id, category, slot)`.
- **Lists vs realtime:** FE loads lists via these routes, then subscribes to Supabase Realtime `postgres_changes` on tables `hotels`, `clips`, `jobs`, `runners` (schema `public`) with the browser client and refetches/patches on change. No realtime on `reels`/`events`.

## Routes

| # | Method + path | Request | 2xx response | Errors |
|---|---|---|---|---|
| 1 | `GET /api/hotels` | query `HotelListQuery` (`status` comma list, `q` search name/portal id) | 200 `HotelListResponse` | 400 |
| 2 | `GET /api/hotels/:id` | `id` uuid | 200 `HotelDetailResponse` | 400, 404 |
| 3 | `POST /api/hotels/import` | body `ImportRequest` (`{csv, start?}` or `{rows, start?}`) | 201 `ImportResponse` | 400 |
| 4 | `GET /api/qc/queue` | query `ReviewQueueQuery` (`hotelId?`, `limit` default 50) | 200 `ReviewQueueResponse` | 400 |
| 5 | `POST /api/qc` | body `QcActionInput` | 200 `QcActionResponse` | 400, 404, 409 |
| 6 | `GET /api/jobs` | query `JobsListQuery` (`status?`, `type?`, `hotelId?`, `limit` default 100) | 200 `JobsListResponse` | 400 |
| 7 | `POST /api/jobs/:id/retry` | none | 200 `JobRetryResponse` | 404, 409 (job queued/running) |
| 8 | `GET /api/runners` | none | 200 `RunnersResponse` | - |
| 9 | `GET /api/clips/:id/url` | `id` uuid | 200 `SignedUrlResponse` | 404 (no clip or no `storage_path`) |

### Behaviour notes
1. **Hotels list:** ordered by `created_at desc`. `counts.clips` from `clips_current`; `activeJobs` = queued + running, `failedJobs` = failed.
2. **Hotel detail:** `categories` always has all 6 entries in `CATEGORIES` priority order with `quota`; `clips` ordered by slot, each with signed `url` (null if no file). `reels` ordered by `scout_category, pick_rank`. `jobs` = latest 50 for the hotel.
3. **Import:** `csv` is parsed with papaparse (`header: true`), headers as `data/hotels_batch1.csv` (`hotel_id,hotel_name,city,country[,ig_hint]`), each row validated with `HotelImportRow`. `hotel_id` -> `hotels.portal_id`. Existing `portal_id` -> `skipped` (reason `duplicate`), invalid rows -> `errors` (1-based data row); valid rows still insert. If `start` (default true) enqueue `find_account` per inserted hotel via `enqueueArgs()` and set status `finding`. Writes one `events` row kind `import`.
4. **Review queue:** current clips with `qc_status = pending` and a `storage_path`, oldest first; `total` = count before `limit`.
5. **QC action** (`QC_ACTION_TO_STATUS` maps action -> `qc_status`). Sets `qc_status`, `rating`, `remark`, `reviewed_at`; writes `events` kind `qc_action` (`entity: clip`, data `{action, rating, remark, version}`).
   - Idempotent: same action on a clip already in that status -> 200, no new job (`enqueuedJobId: null`). Clip not current version, or already reviewed with a different action -> 409 `conflict`.
   - `approve`: if every current slot of the hotel is approved and no queued/running jobs remain for it -> enqueue `export_hotel`.
   - `needs_editing`: enqueue `revise_clip {hotelId, clipId, remark}` (worker writes a new clip row, same reel and slot, `version + 1`).
   - `reject`: mark the clip's reel `discarded = true, discard_reason = 'qc_reject'`; take the next best reel of the same category (`discarded = false`, not used by another current clip, by `pick_rank` then `scout_score desc`), set `picked = true`; enqueue `download_reel {.., slot, version: clip.version + 1}`, or `inspect_and_cut` directly if that reel already has `raw_path`. No candidate -> `enqueuedJobId: null` (hotel may then export with fewer clips).
   - Hotel status: `reviewing` while pending clips exist; `exporting` once `export_hotel` is enqueued; export sets `exported`. Go hotel with nothing approved and nothing left to review/source -> terminal `no_usable_clips`. Decided in SQL by `check_hotel_complete` (after every QC action and every `complete_job`).
   - The event `qc_action.data.user` is `auth.uid()` (the `p_user` argument is ignored for signed-in callers).
6. **Jobs list:** newest first; `counts` = totals per `JobStatus` (ignores filters except `hotelId`).
7. **Retry:** calls `rpc("retry_job", {p_id})` (failed/done -> queued, attempts reset). DB raises `P0002` when not retryable -> map to 409 (404 if id missing).
8. **Runners:** all `runners` rows. FE derives "stale" if `last_seen` older than 2 min. `paused_until` shown as countdown.
9. **Signed URL:** `storage.from("clips").createSignedUrl(storage_path, 3600)`; `expiresAt` ISO.

## Job queue RPCs (worker / IG runner / BE, via `supabase.rpc`)
Grants: **W** = service role only (worker, IG runner, scripts); **A** = also `authenticated` (web).
| Function | Grant | Args | Returns |
|---|---|---|---|
| `enqueue_job` | A | `enqueueArgs(spec)` -> `{p_type, p_runner, p_payload, p_dedupe_key, p_not_before?}` (+ `p_max_attempts?`) | `JobRow` (existing row if `dedupe_key` already used) |
| `claim_job` | W | `{p_runner: "local"\|"cloud", p_worker, p_hotel_ids?: uuid[]}` (`p_hotel_ids` scopes the claim to those hotels: tests / demo) | 0 or 1 `JobRow` -> `.maybeSingle()` |
| `complete_job` | W | `{p_id, p_worker}` | 0 or 1 `JobRow` (`.maybeSingle()`; null = lease lost). Then runs `check_hotel_complete(hotel)` for every non-export job |
| `fail_job` | W | `{p_id, p_worker, p_error, p_retry_delay_seconds?=30, p_retry?=true, p_keep_attempt?=false}` | 0 or 1 `JobRow` (queued with `not_before` while `attempts < max_attempts` or `p_keep_attempt`, else failed). `p_keep_attempt` requeues without consuming an attempt (IG breaker / budget) |
| `touch_job` | W | `{p_id, p_worker}` | boolean (lease still held); loop heartbeats every 30 s |
| `retry_job` | A | `{p_id}` | `JobRow` |
| `requeue_stale_jobs` | W | `{p_timeout?: "2 minutes"}` | int (count); stale = `coalesce(heartbeat_at, started_at)` older than timeout |
| `pause_runner_jobs` | W | `{p_runner, p_until}` | int: pushes `not_before` of queued jobs (IG circuit breaker) |
| `apply_qc_action` | A | `{p_clip_id, p_action, p_rating?, p_remark?, p_user?}` | jsonb `{clip, enqueued_job_id}`; `P0002` not found, `HS409` conflict |
| `replace_clip_reel` | W | `{p_clip_id, p_reason?}` | job uuid \| null (null = slot unfilled) |
| `check_hotel_complete` | W | `{p_hotel_id}` | export job uuid \| null. The single "hotel done" decision: pending clips -> `sourcing`->`reviewing`; >=1 approved and nothing pending/needs_editing/active -> enqueue `export_hotel` (dedupe `export:{hotelId}:{n}`), status `exporting`; 0 approved -> `no_usable_clips` |

Each transition writes `events` (`entity: job`, kinds `job_enqueued|job_started|job_done|job_retry|job_failed`). Validate claimed jobs with `parseJob(row)`. Hotel status changes made in SQL write `events` kind `hotel_status` (`entity: hotel`).

## Views (security_invoker: RLS of the caller applies; `authenticated` + service role)
| View | Columns | Notes |
|---|---|---|
| `hotel_summary` | `id, portal_id, name, city, country, ig_handle, ig_account_type, verdict, status, coverage, clips_total, clips_pending, clips_approved, clips_needs_editing, clips_rejected, slots_target (10), active_jobs, failed_jobs, llm_calls, cost_usd, created_at, updated_at` | One row per hotel; clip counts from `clips_current`; jobs counts queued+running / failed. Use for the hotels list instead of loading reels/clips/jobs (S10). |
| `hotel_costs` | `hotel_id, llm_calls, cost_usd` | Sum of `events.data.costUsd` for kind `llm_call` (replay/synthetic calls cost 0). Hotels without LLM calls have no row. |
| `clips_current` | all `clips` columns | Latest version per hotel/category/slot. |

`runners.daily_budget` (int, default 300): written by the IG runner on start from `IG_DAILY_BUDGET`; UI shows `requests_today / daily_budget`.

## Storage paths (`storagePath` in `@hsa/shared/rules`)
`raw/{portalId}/{igCode}.mp4`, `clips/{portalId}/{portalId}_{Category}_{slot}_v{version}.mp4`, `frames/{portalId}/covers/{igCode}.jpg`, `frames/{portalId}/grids/{name}.jpg`. Exported file names drop the version: `clipFileName()`.

## Phase 3 additions (FE-INT)
- `GET /api/hotels` now reads view `hotel_summary` (no per-request table scans). Query adds `verdict` (`go|skip|not_found|none`), filtered server-side with `status` and `q`. Each item gains optional `costUsd` (LLM cost). `counts.reels`/`counts.picked` are 0 (not in the view; unused by the UI).
- `GET /api/costs` -> 200 `{ costs: [{ hotelId, llmCalls, costUsd }], totalUsd }` from view `hotel_costs`. Schemas live in `apps/web/lib/schemas.ts`.
- `POST /api/hotels/import` limits: body 1 MB (CSV), 2000 rows. Over the limit -> **413** `{ error: { code: "bad_request", message, details: { maxBytes, maxRows } } }`.
- `POST /api/qc` no longer sends `p_user`; `apply_qc_action` takes the user from `auth.uid()`.
- Runner card budget comes from `runners.daily_budget` (replaces `NEXT_PUBLIC_IG_DAILY_BUDGET`).
