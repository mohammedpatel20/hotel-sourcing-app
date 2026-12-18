# Hotel Video Sourcing: Web App + Chrome Extension Plan

Plug Media internal. Never write the client's name anywhere (code, data, prompts, UI, commits). Use `CLIENT` / "Client Portal".

Version 1.1 (2026-12-06) | Owner: Mohammed Patel | Status: Ready to execute | Branch: `explore/browser-app`
Replaces, as the chosen direction: `docs/DESKTOP_PLAN.md` (Tauri, branch `feat/local-mvp`) and `docs/BROWSER_APP_OPTION.md` (extension-only exploration).

Changes in 1.1: **no Google Drive / Google Cloud in this version**, clips are saved to a local folder on the owner's computer; the **extension is the media engine** (heavy work), the **web app is the brain + data management**; hosting on **GitHub Pages**.

---

## 0. Summary

A **static web app** plus a **Chrome extension**. All heavy work runs **in the user's browser, inside the extension**; nothing heavy is hosted.

| Piece | Role | Hosting / cost |
|---|---|---|
| **Web app** (React, static files) | Data management and decisions: dashboard, hotels, QC screens, review queue, jobs, team, settings; job orchestration; **Claude calls**; export list / `submission.csv` | **GitHub Pages** (free; private repo needs GitHub Pro/Team, else Cloudflare Pages). No server code |
| **Chrome extension** (unpacked) | Media engine: Instagram (find, list, covers, download) in the user's logged-in tab; frame grabs + contact sheets; local checks; WebCodecs cut + encode; **writes clips to the local folder**; plays clips for QC; export renaming | Zip from a private GitHub Release, loaded in developer mode |
| **Local folder** (owner's computer) | Raw reels (temporary) and final clips, export folder per hotel | chosen once in extension settings, changeable |
| **Supabase** (hosted) | Database + auth + realtime. No edge functions, no file storage | Pro plan recommended (~USD 25/month) |
| **Anthropic** | Called directly from the web app; key read from a Supabase table only signed-in users can read | usage-based; spend limit set |

No Google Cloud project, no OAuth client, no service account. Drive (or another shared store) can be added in a later version for remote QC.

Effort: about **10 to 12 working days** (phases W0 to W6), same multi-agent process as the MVP.

---

## 1. Requirements and decisions

| # | Item | Decision |
|---|---|---|
| R1 | Simplest, fastest, browser-based; no heavy hosted code | static web app + extension, in-browser processing |
| R2 | Data in Supabase, videos on the owner's computer | Supabase = DB + auth only, **no edge functions**; videos never leave the owner's machine (except the final upload to the Client Portal, done by the user) |
| R3 | Instagram in the user's own browser | extension uses the user's logged-in Instagram tab; each user's own account |
| R4 | Anthropic key | **Option B**: one team key in Supabase table `app_secrets`, readable only by signed-in team members; loaded into memory after login |
| R5 | Extension distribution | **unpacked, developer mode**; in-app "update available" banner; minimum version enforced |
| R6 | Platforms | Chrome on macOS (Apple Silicon) and Windows |
| R7 | Keep existing code | `main` (MVP), `feat/local-mvp` (desktop plan) stay untouched |
| R8 | Split | extension = heavy media + Instagram + files; web app = data, decisions, Claude, UI |
| R9 | Hosting | GitHub Pages; the extension only accepts messages from the exact Pages origin (or custom domain) |
| D1 | Who does QC | **Owner of the hotel QCs it on their own computer** (clips are local). Others see status, counts, costs and a small poster image per clip, but can't play another owner's clips. Admin can reassign a hotel (new owner re-downloads) |
| D2 | Delivery | local export folder per hotel `"{HotelID} - {HotelName}"` with `{HotelName}_{Category}_{NN}.mp4` sequential per category + `submission.csv`; user uploads to the Client Portal |
| D3 | File names | confirm the Client Portal accepts these names |

---

## 2. Architecture

```
 ┌──────────────────────────────── User's Chrome ─────────────────────────────────┐
 │                                                                                │
 │  Web app tab (GitHub Pages)                 Extension                Instagram │
 │  ┌──────────────────────────┐   messages   ┌────────────────────┐  tab (user │
 │  │ React UI (hotels, QC,    │◄────────────►│ service worker     │  logged in)│
 │  │ jobs, team, settings)    │  external    │ offscreen document │◄──content──┤
 │  │ Orchestrator: claims     │  connect     │  - IG find/list/dl │   script   │
 │  │ jobs, calls Claude,      │              │  - frames, sheets  │            │
 │  │ decides, writes DB       │              │  - local checks    │            │
 │  └──────────┬───────────────┘              │  - WebCodecs encode│            │
 │             │                              │  - file writes     │            │
 │             │                              └─────────┬──────────┘            │
 └─────────────┼────────────────────────────────────────┼───────────────────────┘
               │                                        │
      Supabase (DB, auth, realtime, RLS)     Local folder (File System Access)
      Anthropic API (team key)                 raw/  clips/  export/
```

- **Bridge**: the web app origin is listed in the extension's `externally_connectable`; the page calls `chrome.runtime.sendMessage(EXT_ID, …)` / `connect`. Only small data crosses: profile/reel lists, contact sheets (JPEG, ~100–300 KB), check results, cut instructions, file status. **Raw video never leaves the extension.**
- **Clip playback for QC**: the extension serves the clip to the web app as chunks over a port (or the web app opens the extension's own player page in an iframe). W0 picks the simpler one.
- **Local folder**: chosen in the extension's settings page with `showDirectoryPicker`; handle kept in IndexedDB; Chrome's "allow on every visit" permission avoids repeated prompts (fallback: re-grant click once per session). Layout: `raw/{hotelId}/…` (temporary), `clips/{hotelId}/{clipId}_v{n}.mp4`, `export/{HotelID} - {HotelName}/`.
- **Work runs only while Chrome is open** with the web app tab (banner: "Processing, keep this tab open"); the extension's offscreen document does the media work.
- **Fallback** if the extension isn't installed: drag-and-drop a reel file onto the web app to cut it (manual mode, slower).

---

## 3. Data model (changes from `main`)

Reuse the 8 MVP migrations as the base and add:

| Change | Purpose |
|---|---|
| `profiles(user_id, display_name, role admin|reviewer|sourcer, active)` | invite-only team, roles |
| `hotels.owner_id` | owner processes and QCs the hotel |
| `clips.local_name`, `clips.size_bytes`, `clips.sha256`, `clips.poster` (small JPEG, ≤ 30 KB); drop use of Supabase Storage paths | clip lives on the owner's disk; poster lets others see it |
| `reels.raw_local` (bool) | raw reel present on the owner's disk |
| `workers(id, user_id, browser, ext_version, app_version, last_seen, ig_status, requests_today, daily_budget)` | one row per browser session; replaces `runners` |
| `app_secrets(name, value)` with RLS `select` for active team members only | Anthropic key (option B) |
| `app_meta(min_ext_version, latest_ext_version, ext_download_url, min_app_version)` | extension update banner / blocking |
| RLS rewrite | team reads hotels/status/cost; only the **owner** writes their hotel's reels/jobs/clips/QC; `admin` manages team and reassigns hotels |
| Job functions granted to `authenticated` with ownership checks (`claim_job` only claims jobs of the caller's hotels) | browser is the worker; no service key anywhere |
| `events.user_id`; cost views per hotel and per user | spend tracking |

---

## 4. Pipeline

| Step | Extension (media engine) | Web app (brain) |
|---|---|---|
| Import | "Import from Client Portal": reads the portal list page (port of `portal_extract_ig_links.js`) | paste/upload CSV; writes hotels |
| Find account | IG search + profile check (`ig_search_results.js`, `ig_profile_check.js`) | Finder prompt decides |
| List reels | reads the Reels grid / in-page JSON at human pace; throttle, daily budget, breaker per user | stores reels |
| Scout | fetches covers, builds contact sheet (256 px tiles) | Claude Scout + quota allocator |
| Download | best mp4 (`ig_download_best_mp4.js`) → `raw/` | marks `raw_local` |
| Local checks | from decoded frames: resolution/aspect/black bars, darkness, fades + scene cuts, static shot, faces (MediaPipe), on-screen text | may reject without an LLM call |
| Inspect | frames at 10/30/50/70/90% + detected cut points → contact sheet (384 px) | Claude Inspector → keep segments |
| Cut + encode | WebCodecs decode → straight cuts (max 2) → H.264 (hardware), silent, 9:16 ≥ 720x1280, 30 fps, bitrate stepped down until < 10 MB, < 30 s → mp4 muxer → spec check → `clips/` + poster | writes clip row |
| QC | plays the local clip | same screens and shortcuts as the MVP; owner only |
| Rework | re-cuts from the raw reel | Reviser prompt with Mo's remark; reject → next reel |
| Export | copies approved clips into `export/{HotelID} - {HotelName}/` as `{HotelName}_{Category}_{NN}.mp4` + `submission.csv`; "Reveal folder" | builds the list and CSV content |
| Cleanup | deletes `raw/` for the hotel after export (default) | |

**Claude calls** go directly from the web app (`anthropic-dangerous-direct-browser-access: true`), same prompts, same zod validation, same cost events. Replay mode stays for tests and demos.

---

## 5. Security

| Item | Rule |
|---|---|
| Supabase | anon key only in the web app/extension (public by design); RLS on every table; signup off; invites only; no service-role key in any client |
| Anthropic key (option B) | readable only by active team members via RLS; held in memory, never in localStorage, never logged; **monthly spend limit**; dedicated key; rotate by updating one row |
| Extension | `externally_connectable` limited to the exact app origin; verifies `sender.origin` and validates every message (zod); host permissions limited to instagram.com, its CDN hosts and the Client Portal domain; no remote code; stable ID via manifest `key`; file access only inside the chosen folder |
| Instagram | user's own session; never exported; human pace; breaker pauses that user's IG jobs |
| Web app | static, strict Content-Security-Policy (connect-src limited to Supabase and Anthropic); no secrets in the bundle (only Supabase URL + anon key); site is public on Pages but useless without an invited login |
| Logging | same pino-style structured logs in the browser and extension (console + optional upload of error events to `events`), redaction of keys/tokens |

---

## 6. Repo layout (on `explore/browser-app`, additive)

```
apps/webapp/            NEW static React app (Vite): UI + orchestrator + Claude client
apps/extension/         NEW MV3 extension: IG bridge, offscreen media engine, folder access
packages/shared/        existing: schemas, rules, prompts, quota, logger (browser-safe parts)
packages/media-web/     NEW WebCodecs cut/encode, frame sampling, contact sheets, local checks (used by the extension)
packages/ig-bridge/     NEW typed message protocol shared by webapp and extension
supabase/migrations/    existing + new multi-user migrations
.github/workflows/      ci.yml, pages-deploy.yml, extension-release.yml, db-migrate.yml
docs/                   ADR-004-browser-app.md, EXTENSION_INSTALL.md, RUNBOOK_WEB.md
```
`apps/web`, `apps/worker`, `apps/ig-runner` stay for reference/reuse.

---

## 7. CI/CD

| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | push / PR | typecheck, lint, unit, integration on a local Supabase in the runner, Playwright on the web app (mock bridge + replay LLM) |
| `pages-deploy.yml` | push to the deploy branch | build static app with public config (Supabase URL + anon key from GitHub variables) → GitHub Pages |
| `extension-release.yml` | tag `ext-v*` | build, zip, attach to a **private GitHub Release**, update `app_meta.latest_ext_version` |
| `db-migrate.yml` | manual | `supabase db push` to the hosted project (never runs `seed.sql`) |

GitHub secrets: Supabase access token / DB password (migrations) only. **No Anthropic key in GitHub** (it lives in `app_secrets`, set once by the admin).

---

## 8. Phases and tickets

```
W0  Spike ............................... 2 days
W1  Supabase multi-user + schema ........ 2 days
W2  Extension (IG + folder access) ...... 2 days    } parallel
W3  Media engine + local checks ......... 2.5 days  }
W4  Web app UI + orchestrator ........... 2.5 days
W5  Export, CI/CD ....................... 1 day
W6  QA, review, pilot ................... 1.5 days
```

### W0 Spike (gate: go / adjust, ADR-004)
| Ticket | Owner | Done when |
|---|---|---|
| W0.1 | EXT | extension lists one public hotel profile's reels from a logged-in tab and returns them to a test page; downloads one reel into the chosen local folder |
| W0.2 | MEDIA | in the extension's offscreen document: WebCodecs trim with 2 straight cuts, H.264 9:16 silent < 10 MB, passes spec check; **on M1 Chrome and on a Windows Chrome** |
| W0.3 | EXT | folder permission persists across Chrome restarts (or one-click re-grant); web app plays a local clip via the bridge |
| W0.4 | ARC | RLS draft for roles and ownership; reviewed against flows (import, process own, QC own, reassign) |

### W1 Supabase
| Ticket | Owner | Done when |
|---|---|---|
| W1.1 | OPS | hosted project, signup off, SMTP for invites, `app_secrets` row set by admin |
| W1.2 | ARC | migrations (section 3) |
| W1.3 | QA | RLS test suite: sourcer A cannot write B's hotels/jobs/clips, team-only read of `app_secrets`, anon reads nothing |

### W2 Extension
| Ticket | Owner | Done when |
|---|---|---|
| W2.1 | EXT | MV3 skeleton, stable ID, `externally_connectable` + sender check, typed protocol (`packages/ig-bridge`), version handshake, settings page with folder picker |
| W2.2 | EXT | find account, list reels, covers, download to `raw/`, Client Portal import; human-pace throttle + breaker signals |
| W2.3 | EXT | recorded-HTML fixtures + unit tests for parsers |

### W3 Media engine
| Ticket | Owner | Done when |
|---|---|---|
| W3.1 | MEDIA | `packages/media-web`: probe, frame sampler, contact sheets, cut + encode, spec check, poster |
| W3.2 | MEDIA | local checks (dark, fades/cuts, static, black bars, faces, text) with thresholds in `rules.ts`; tests on synthetic clips |

### W4 Web app
| Ticket | Owner | Done when |
|---|---|---|
| W4.1 | FE | Vite app: login (email + password / OTP), hotels (owner, Mine/All), Hotel QC, review queue, jobs, team (admin), settings, extension status + update banner, drag-and-drop fallback |
| W4.2 | AIE | orchestrator: job loop, Claude client (key from `app_secrets`, replay mode), agents, quota, handlers calling the extension; ownership-scoped claims; resume after tab reload |
| W4.3 | QA | Playwright with mocked bridge + replay LLM: full chain import → export |

### W5 Export, CI/CD
| Ticket | Owner | Done when |
|---|---|---|
| W5.1 | EXT | export folder per hotel, renaming, `submission.csv`, raw cleanup, "Reveal folder" |
| W5.2 | OPS | workflows (section 7), Pages setup, `docs/EXTENSION_INSTALL.md` |

### W6 QA, review, pilot
| Ticket | Owner | Done when |
|---|---|---|
| W6.1 | QA | Mac + Windows: install extension, pick folder, sign in, 3 hotels end to end, two users working in parallel without overwriting |
| W6.2 | QA | live cost per hotel < USD 0.50; eval comparison with/without local checks (needs Mo's labels) |
| W6.3 | REV | security review (section 5), RLS, extension permissions, CSP |
| W6.4 | ORC | deploy web app, publish extension zip `ext-v0.1.0`, invite team |

---

## 9. Agent team

| Role | Tier | Tickets |
|---|---|---|
| ORC | top | gates, setup with Mo, releases |
| ARC | top | W0.4, W1.2, ADR-004 |
| EXT (extension) | top | W0.1, W0.3, W2, W5.1 |
| MEDIA (WebCodecs / vision checks) | top | W0.2, W3 |
| AIE | top | W4.2 |
| FE | mid | W4.1 |
| OPS | mid | W1.1, W5.2 |
| QA | mid | W1.3, W2.3, W4.3, W6.1, W6.2 |
| REV | mid | W1 gate, W6.3 |

Rules from `docs/CONTEXT.md` carry over (machine safety, no extra deps beyond each ticket's list, contracts frozen after W1.2, DEVLOG + HANDOFF, stop after 2 failed attempts).

---

## 10. Risks

| Risk | Mitigation |
|---|---|
| WebCodecs H.264 encode missing or slow on some Windows machines | W0.2 on Windows first; fallback ffmpeg.wasm (slower) behind a feature check |
| MV3 offscreen document / service worker lifetime | offscreen document kept alive while jobs run; jobs resume from Supabase state; heartbeats + stale requeue as in the MVP |
| Folder permission prompts | persistent permission (Chrome "allow on every visit"); one-click re-grant otherwise |
| Only the owner can QC (clips are local) | accepted for v1; posters + status visible to all; admin reassigns; shared storage (e.g. Drive) is a later add-on |
| Owner's disk lost or folder deleted | clips can be regenerated from Supabase state (re-download + re-cut); export folder is the deliverable |
| Instagram DOM/JSON changes | parsers isolated with fixtures; breaker stops retry storms; same exposure as today's scripts |
| Anthropic key readable by team members (option B) | dedicated key, spend limit, rotate one row, deactivate users in `profiles` |
| Unpacked extension never auto-updates | update banner + `min_ext_version` block |
| Pages site is public | invite-only auth + RLS; nothing secret in the bundle; extension checks the origin |
| Supabase free tier pauses | Pro plan |

---

## 11. Definition of done (v0.1.0)

| Area | Check |
|---|---|
| Install | extension loads unpacked on Mac and Windows Chrome; folder picked; web app opens from its Pages URL |
| Team | admin invites users; roles work; two sourcers work in parallel without overwriting |
| Pipeline | import (CSV or Client Portal) → find → list → scout → download → local checks → inspect → cut/encode → local clip → QC (approve / needs editing → v2 / reject → next reel) → export |
| Delivery | local export folder with `{HotelName}_{Category}_{NN}.mp4` + `submission.csv` |
| Quality | spec check passes for every clip; eval with Mo's labels |
| Cost | per hotel and per user visible; < USD 0.50 per hotel |
| Security | REV pass: RLS, no service key, CSP, extension permissions and origin check, key mitigations |

---

## 12. Needed from Mo
1. Confirm D3 (Client Portal accepts the file names).
2. GitHub plan of the repo owner (Pro/Team for Pages on a private repo; otherwise Cloudflare Pages).
3. Supabase account/org and Pro plan OK (needed from W1).
4. A dedicated Anthropic key with a spend limit, entered once by Mo into `app_secrets` (via Supabase dashboard; never pasted in chat or committed).
5. Windows machine for W0.2 / W6.1.
