# Hotel Video Sourcing: Web App + Chrome Extension Plan

Plug Media internal. Never write the client's name anywhere (code, data, prompts, UI, commits). Use `CLIENT` / "Client Portal".

Version 1.0 (2026-12-06) | Owner: Mohammed Patel | Status: Ready to execute | Branch: `explore/browser-app`
Replaces, as the chosen direction: `docs/DESKTOP_PLAN.md` (Tauri, branch `feat/local-mvp`) and `docs/BROWSER_APP_OPTION.md` (extension-only exploration).

---

## 0. Summary

A **static web app** plus a **small Chrome extension**. All heavy work runs **in the user's browser**; nothing heavy is hosted.

| Piece | Role | Hosting / cost |
|---|---|---|
| **Web app** (React, static files) | Dashboard, QC, review queue, jobs, team, settings; **in-browser pipeline**: cover grids, frame sampling, local checks, cut + encode (WebCodecs), Claude calls, Google Drive upload, export | Static hosting (Vercel / Netlify / Cloudflare Pages free tier). No server code |
| **Chrome extension** (unpacked, small) | Instagram bridge only: works in the user's logged-in Instagram tab to find accounts, list reels, fetch reel videos and covers, then hands them to the web app | Zip from a private GitHub Release, loaded in developer mode |
| **Supabase** (hosted) | Database + auth + realtime. No edge functions, no storage for videos | Pro plan recommended (~USD 25/month) |
| **Google Drive** | Final clips (playable by any reviewer) + optional delivery Sheet | Mo's Google account / Workspace |
| **Anthropic** | Called directly from the browser; key read from a Supabase table only logged-in users can read | usage-based; spend limit set |

Effort: about **10 to 13 working days** (phases W0 to W6), same multi-agent process as the MVP.

---

## 1. Requirements and decisions

| # | Item | Decision |
|---|---|---|
| R1 | Simplest, fastest, browser-based; no heavy hosted code | static web app + extension, in-browser processing |
| R2 | Data in Supabase, videos in Google Drive | yes; Supabase = DB + auth only, **no edge functions** |
| R3 | Instagram in the user's own browser | extension uses the user's logged-in Instagram tab; each user's own account |
| R4 | Anthropic key | **Option B**: one team key in Supabase table `app_secrets`, readable only by signed-in team members; loaded into memory after login |
| R5 | Extension distribution | **unpacked, developer mode**; in-app "update available" banner; minimum version enforced |
| R6 | Platforms | Chrome on macOS (Apple Silicon) and Windows; reviewers may use any modern browser for QC |
| R7 | Keep existing code | `main` (MVP), `feat/local-mvp` (desktop plan) stay untouched |
| D1 | Google account type | **Assumed: Google Workspace** with a team Shared Drive and the OAuth app marked *Internal* (no Google verification). Works with personal Gmail too (OAuth app in testing mode, up to 100 test users, "unverified app" notice) — confirm |
| D2 | Delivery | **Assumed: Drive folder per hotel + `submission.csv`**, plus an optional **Google Sheet** row per clip (toggle in Settings, default off) — confirm |
| D3 | Who does QC | **Assumed: any team member with role `admin` or `reviewer` can QC any hotel** (clips are in Drive); sourcers QC their own hotels — confirm |
| D4 | File names | `{HotelName}_{Category}_{NN}.mp4` sequential per category, hotel folder `"{HotelID} - {HotelName}"` (from the desktop plan); confirm the Client Portal accepts these names |

---

## 2. Architecture

```
            ┌───────────────────────── User's Chrome ─────────────────────────┐
            │                                                                  │
            │  Web app tab (https://<app domain>)          Instagram tab       │
            │  ┌──────────────────────────────┐          (user logged in)     │
            │  │ React UI (QC, hotels, jobs)  │                ▲              │
            │  │ Pipeline worker (Web Worker) │   messages     │ content      │
            │  │  - claim jobs (own hotels)   │◄─────────────► │ script       │
            │  │  - covers grid, frames       │  extension     │              │
            │  │  - local checks              │  bridge   ┌────┴───────────┐  │
            │  │  - WebCodecs cut + encode    │           │ Extension      │  │
            │  │  - Claude API calls          │           │ (service worker│  │
            │  │  - Drive upload              │           │  + offscreen)  │  │
            │  │ OPFS: temporary raw reels    │           └────────────────┘  │
            │  └──────────────────────────────┘                               │
            └──────────┬──────────────────┬───────────────────┬──────────────┘
                       │                  │                   │
               Supabase (DB, auth,   Google Drive API    Anthropic API
               realtime, RLS)        (OAuth token)       (team key)
```

- **Extension bridge**: the web app domain is listed in the extension's `externally_connectable`, so the page can call `chrome.runtime.sendMessage(EXT_ID, …)`. The extension answers small requests (search, list reels, covers as data URLs) directly. **Video bytes** (5 to 20 MB) are passed in chunks over a long-lived port and reassembled in the page into OPFS (spike W0 confirms speed; fallback: the extension writes the file through a content script injected into the web app page and `postMessage` with transferable `ArrayBuffer`s).
- **Pipeline worker** runs in a Web Worker in the web app tab. It works only while that tab is open (banner: "Processing, keep this tab open").
- **Reviewers** (QC only) don't need the extension: they open the web app, sign in, and watch clips from Drive.

---

## 3. Data model (changes from `main`)

Reuse the 8 MVP migrations as the base and add:

| Change | Purpose |
|---|---|
| `profiles(user_id, display_name, role admin|reviewer|sourcer, active)` | invite-only team, roles |
| `hotels.owner_id`, `hotels.drive_folder_id` | owner processes the hotel; Drive folder |
| `clips.drive_file_id`, `clips.drive_url`; drop use of Supabase Storage paths | clip lives in Drive |
| `reels.raw_local` (bool) | raw reel present only in the owner's browser (OPFS) |
| `workers(id, user_id, browser, ext_version, app_version, last_seen, ig_status, requests_today, daily_budget)` | one row per browser session; replaces `runners` |
| `app_secrets(name, value)` with RLS `select` for active team members only | Anthropic key (option B) |
| `app_meta(min_ext_version, latest_ext_version, ext_download_url, min_app_version)` | extension update banner / blocking |
| RLS rewrite | everyone in the team reads hotels/status/cost; only the **owner** writes their hotel's reels/jobs/pipeline fields; `admin` and `reviewer` (and the owner) can run QC actions; `admin` manages team and reassigns hotels |
| Job functions granted to `authenticated` with ownership checks (`claim_job` only claims jobs of the caller's hotels) | browser is the worker; no service key anywhere |
| `events.user_id`; cost views per hotel and per user | spend tracking |

The single runner split (`local` / `cloud`) collapses to one browser worker per owner; IG job types still require the extension to be connected (`beforeClaim` checks the bridge).

---

## 4. Pipeline in the browser

| Step | Where | How |
|---|---|---|
| Import | web app | paste/upload CSV; **"Import from Client Portal"** button: extension reads the portal list page (port of `portal_extract_ig_links.js`) |
| Find account | extension | Instagram search + profile check in the IG tab (`ig_search_results.js`, `ig_profile_check.js`); Finder prompt decides |
| List reels | extension | reads the Reels grid / in-page JSON at human pace (`ig_reels_grid_label.js`); throttle, daily budget, circuit breaker per user |
| Scout | web app | covers → canvas contact sheet (256 px tiles) → Claude Scout → quota allocator |
| Download | extension → web app | best mp4 URL from the reel page (`ig_download_best_mp4.js`), fetched by the extension, streamed to the page, saved in OPFS |
| Local checks | web app | from decoded frames: resolution/aspect/black bars, darkness, fades + scene cuts (luminance + frame difference), static shot, faces (MediaPipe face detector), on-screen text (small text detector); results go into the Inspector prompt and can reject without an LLM call |
| Inspect | web app | frames at 10/30/50/70/90% **plus** detected cut points → contact sheet (384 px) → Claude Inspector → keep segments |
| Cut + encode | web app | WebCodecs decode → straight cuts (max 2) → H.264 encode (hardware), silent, 9:16 ≥ 720x1280, 30 fps, bitrate stepped down until < 10 MB, < 30 s → mp4 muxer; spec check in JS |
| Upload | web app | Drive resumable upload into the hotel folder; anyone-with-link reader (or Shared Drive permissions) |
| QC | web app | same screens and shortcuts as the MVP; player streams from Drive |
| Rework | web app | Reviser prompt with Mo's remark; needs the raw reel → **only the owner's browser** can re-cut (job waits for owner); reject → next reel (owner downloads) |
| Export | web app | rename to `{HotelName}_{Category}_{NN}` in the Drive hotel folder, write `submission.csv` there, optional Sheet row; also "Download as zip" for the portal upload |
| Cleanup | web app | delete raw reels from OPFS after export (default) |

**Claude calls** go directly from the browser (`anthropic-dangerous-direct-browser-access: true`), same prompts, same zod validation, same cost events. Replay mode stays for tests and demos.

---

## 5. Security

| Item | Rule |
|---|---|
| Supabase | anon key only in the web app/extension (public by design); RLS on every table; signup off; invites only; no service-role key in any client |
| Anthropic key (option B) | readable only by active team members via RLS; held in memory, never in localStorage, never logged; **monthly spend limit** on the key; dedicated key for this app; rotate by updating one row |
| Google | OAuth via Google Identity Services token client in the web app; scope `drive.file` (only files the app creates) — plus `spreadsheets` only if the Sheet is enabled; tokens in memory |
| Extension | `externally_connectable` limited to the app domain; validates every message (zod); host permissions limited to instagram.com, its CDN hosts and the Client Portal domain; no remote code; stable ID via manifest `key` |
| Instagram | user's own session; never exported; human pace; breaker pauses that user's IG jobs |
| Web app | static, strict Content-Security-Policy (connect-src limited to Supabase, Anthropic, Google APIs); no secrets in the bundle (only Supabase URL + anon key) |
| Logging | same pino-style structured logs in the browser (console + optional upload of error events to `events`), redaction of keys/tokens |

---

## 6. Repo layout (on `explore/browser-app`, additive)

```
apps/webapp/            NEW static React app (Vite): UI + pipeline worker
apps/extension/         NEW MV3 extension (Vite + CRXJS or plain esbuild)
packages/shared/        existing: schemas, rules, prompts, quota, logger (browser-safe parts)
packages/media-web/     NEW WebCodecs cut/encode, frame sampling, contact sheets, local checks
packages/ig-bridge/     NEW typed message protocol shared by webapp and extension
supabase/migrations/    existing + new multi-user/Drive migrations
.github/workflows/      ci.yml, webapp-deploy.yml, extension-release.yml, db-migrate.yml
docs/                   ADR-004-browser-app.md, EXTENSION_INSTALL.md, RUNBOOK_WEB.md
```
`apps/web`, `apps/worker`, `apps/ig-runner` stay for reference/reuse.

---

## 7. CI/CD

| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | push / PR | typecheck, lint, unit, integration on a local Supabase in the runner, Playwright on the web app (mock bridge + replay LLM) |
| `webapp-deploy.yml` | push to the deploy branch | build static app with public config (Supabase URL + anon key from GitHub variables) → deploy to static host (preview per PR) |
| `extension-release.yml` | tag `ext-v*` | build, zip, attach to a **private GitHub Release**, update `app_meta.latest_ext_version` |
| `db-migrate.yml` | manual | `supabase db push` to the hosted project (never runs `seed.sql`) |

GitHub secrets: Supabase access token / DB password (migrations), static host deploy token. **No Anthropic key in GitHub** (it lives in `app_secrets`, set once by the admin).

---

## 8. Phases and tickets

```
W0  Spike ............................... 2 days
W1  Supabase multi-user + schema ........ 2 days
W2  Extension (Instagram bridge) ........ 2 days    } parallel
W3  Browser media + local checks ........ 2.5 days  }
W4  Web app UI + pipeline worker ........ 2.5 days
W5  Drive, export, CI/CD ................ 1.5 days
W6  QA, review, pilot ................... 1.5 days
```

### W0 Spike (gate: go / adjust, ADR-004)
| Ticket | Owner | Done when |
|---|---|---|
| W0.1 | EXT | extension lists one public hotel profile's reels from a logged-in tab and returns them to a test page; fetches one reel's mp4 and streams it to the page (measure MB/s) |
| W0.2 | MEDIA | WebCodecs: trim one reel with 2 straight cuts, encode H.264 9:16 silent < 10 MB, passes spec check; **on M1 Chrome and on a Windows Chrome** |
| W0.3 | WEB | Google Identity Services token → Drive resumable upload → playable link in a `<video>`/preview |
| W0.4 | ARC | RLS draft for roles admin/reviewer/sourcer and ownership; reviewed against flows (import, process own, QC any, reassign) |

### W1 Supabase
| Ticket | Owner | Done when |
|---|---|---|
| W1.1 | OPS | hosted project, signup off, SMTP for invites, `app_secrets` row set by admin |
| W1.2 | ARC | migrations (section 3) |
| W1.3 | QA | RLS test suite: sourcer A cannot write B's hotels/jobs, reviewer can QC any, team-only read of `app_secrets`, anon reads nothing |

### W2 Extension
| Ticket | Owner | Done when |
|---|---|---|
| W2.1 | EXT | MV3 skeleton, stable ID, `externally_connectable`, typed protocol (`packages/ig-bridge`), version handshake |
| W2.2 | EXT | find account, list reels, covers, fetch reel (chunked), Client Portal import; human-pace throttle + breaker signals |
| W2.3 | EXT | recorded-HTML fixtures + unit tests for parsers |

### W3 Browser media + local checks
| Ticket | Owner | Done when |
|---|---|---|
| W3.1 | MEDIA | `packages/media-web`: probe, frame sampler, contact sheets, cut + encode, spec check |
| W3.2 | MEDIA | local checks (dark, fades/cuts, static, black bars, faces, text) with thresholds in `rules.ts`; tests on synthetic clips |

### W4 Web app
| Ticket | Owner | Done when |
|---|---|---|
| W4.1 | FE | Vite app: login (email + password / OTP), hotels (owner, Mine/All), Hotel QC, review queue, jobs, team (admin), settings, extension status + update banner |
| W4.2 | AIE | pipeline worker: job loop in a Web Worker, Claude client (browser, key from `app_secrets`, replay mode), agents, quota, handlers; ownership-scoped claims; resume after tab reload |
| W4.3 | QA | Playwright with mocked bridge + replay LLM: full chain import → export |

### W5 Drive, export, CI/CD
| Ticket | Owner | Done when |
|---|---|---|
| W5.1 | BE | Drive folders per hotel, upload, permissions, export renaming, `submission.csv`, optional Sheet, zip download |
| W5.2 | OPS | workflows (section 7), static host project, `docs/EXTENSION_INSTALL.md` |

### W6 QA, review, pilot
| Ticket | Owner | Done when |
|---|---|---|
| W6.1 | QA | Mac + Windows: install extension, sign in, connect Drive, 3 hotels end to end, QC by a second user without the extension |
| W6.2 | QA | live cost per hotel < USD 0.50; eval comparison with/without local checks (needs Mo's labels) |
| W6.3 | REV | security review (section 5), RLS, extension permissions, CSP |
| W6.4 | ORC | deploy web app, publish extension zip `ext-v0.1.0`, invite team |

---

## 9. Agent team

| Role | Tier | Tickets |
|---|---|---|
| ORC | top | gates, setup with Mo, releases |
| ARC | top | W0.4, W1.2, ADR-004 |
| EXT (extension) | top | W0.1, W2 |
| MEDIA (WebCodecs / vision checks) | top | W0.2, W3 |
| AIE | top | W4.2 |
| FE | mid | W4.1 |
| BE | mid | W0.3, W5.1 |
| OPS | mid | W1.1, W5.2 |
| QA | mid | W1.3, W2.3, W4.3, W6.1, W6.2 |
| REV | mid | W1 gate, W6.3 |

Rules from `docs/CONTEXT.md` carry over (machine safety, no extra deps beyond each ticket's list, contracts frozen after W1.2, DEVLOG + HANDOFF, stop after 2 failed attempts).

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| WebCodecs H.264 encode missing or slow on some Windows machines | W0.2 on Windows first; fallback ffmpeg.wasm (slower) behind a feature check |
| Moving 5 to 20 MB reels extension → page is slow | W0.1 measures; chunked port transfer; fallback content-script `postMessage` with transferables |
| Tab closed mid-pipeline | jobs resume from Supabase state; heartbeats + stale requeue as in the MVP; raw reels persist in OPFS |
| Instagram DOM/JSON changes | parsers isolated with fixtures; breaker stops retry storms; same exposure as today's scripts |
| Anthropic key readable by team members (option B) | dedicated key, spend limit, rotate one row, deactivate users in `profiles` |
| Rework needs the raw reel on the owner's browser | jobs for re-cut wait for the owner; owner's browser re-downloads if OPFS was cleared |
| Unpacked extension never auto-updates | update banner + `min_ext_version` block; extension kept small so updates are rare |
| Google OAuth for personal Gmail shows "unverified app" | Workspace Internal app preferred (D1) |
| Supabase free tier pauses | Pro plan |

---

## 11. Definition of done (v0.1.0)

| Area | Check |
|---|---|
| Install | extension loads unpacked on Mac and Windows Chrome; web app opens from its URL |
| Team | admin invites users; roles work; reviewer QCs without the extension |
| Pipeline | import (CSV or Client Portal) → find → list → scout → download → local checks → inspect → cut/encode → Drive → QC (approve / needs editing → v2 / reject → next reel) → export |
| Delivery | Drive hotel folder with `{HotelName}_{Category}_{NN}.mp4` + `submission.csv` (+ optional Sheet) and zip download |
| Quality | spec check passes for every clip; eval with Mo's labels |
| Cost | per hotel and per user visible; < USD 0.50 per hotel |
| Security | REV pass: RLS, no service key, CSP, extension permissions, key mitigations |

---

## 12. Needed from Mo
1. Confirm D1 to D4 (Google account type, Sheet on/off, who can QC, file names accepted by the Client Portal).
2. Supabase account/org and Pro plan OK.
3. A dedicated Anthropic key with a spend limit, entered once by Mo into `app_secrets` (via Supabase dashboard; never pasted in chat or committed).
4. A Google Cloud project for the OAuth client (I'll give exact steps) and the Shared Drive / folder to use.
5. A static-hosting account (Vercel, Netlify or Cloudflare) linked to the GitHub repo.
6. Windows machine for W0.2 / W6.1.
