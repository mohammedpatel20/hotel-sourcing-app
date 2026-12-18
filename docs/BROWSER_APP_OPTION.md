# Option: browser-only app (Chrome extension, no cloud)

Status: exploration (2026-12-06), branch `explore/browser-app`. Alternative to `docs/DESKTOP_PLAN.md` (Tauri + shared Supabase, branch `feat/local-mvp`). Nothing here is decided.

Never write the client's name anywhere (same rule as all docs).

## Idea
Everything runs **inside the user's existing Chrome/Edge**, as an extension:
- Instagram is used **through the user's own logged-in browser tab**: no cookie export, no yt-dlp, no instaloader. This is what `scripts/browser/*.js` already do by hand today.
- Video work (frames, trims, encode) happens in the browser.
- Files are saved to a **folder the user picks** on their computer. Nothing goes to any cloud.
- AI judging runs either **in the browser** (local model) or as direct calls to Anthropic from the browser with the user's key (hybrid). See section 4.

Works on Mac (M1) and Windows with Chrome or Edge (Chromium). Not Safari or Firefox.

## 1. How each MVP step maps

| Step | Browser implementation | Reuse from repo |
|---|---|---|
| Import hotels | Paste CSV / pick file in the extension page | CSV parsing, schemas |
| Find account | Content script on Instagram search + profile check in the user's tab | `ig_search_results.js`, `ig_profile_check.js` |
| List reels | Content script reads the profile's Reels grid (scrolls at human pace) | `ig_reels_grid_label.js`, `ig_cover_grid.js` |
| Scout covers | Cover images → canvas contact sheet → AI (section 4) | prompts, quota allocator, rules |
| Download | Content script finds the best mp4 for a reel; fetch in page context; save via File System Access | `ig_download_best_mp4.js` |
| Inspect frames | `<video>` + canvas grabs frames at 10/30/50/70/90% → contact sheet → AI | prompts |
| Trim + encode | **WebCodecs** (hardware H.264 decode/encode) + an mp4 muxer; silent, 9:16, CRF-like bitrate loop to stay under 10 MB | rules.ts file spec |
| QC dashboard | Extension page (React), same screens + shortcuts | dashboard components |
| Rework loop | Same, Reviser prompt | prompts |
| Export | Write to the chosen export folder with `{HotelName}_{Category}_{NN}` names + `submission.csv` | exporter naming |
| State | **IndexedDB** (hotels, reels, clips, jobs) inside the browser profile; JSON backup/restore to the folder | schemas |

## 2. What we gain
- **Zero install pain:** no Docker, no Supabase, no Python, no ffmpeg, no signing problems, no Gatekeeper/SmartScreen; load the extension once.
- **Instagram looks like a real person:** same browser, same session, same IP, real page loads. Lowest ban risk of all options, and no cookie-capture problem on Windows.
- **No cloud at all:** no Supabase bill, nothing stored outside the user's machine.
- **Smallest build:** estimated **8 to 12 working days**.

## 3. What we lose / hard parts
| Issue | Impact | Mitigation |
|---|---|---|
| **No shared database** | No multi-user coordination; two people could take the same hotel | Assignment by a shared list (each user imports only their hotels); export CSV per user; or keep a tiny optional sync later |
| **MV3 service worker sleeps after ~30 s idle** | Long pipelines can't run in the background worker | Run the pipeline in an extension tab or an offscreen document kept open while working ("keep this tab open" banner) |
| **Instagram tab must be open** | The pipeline drives a real tab | A dedicated pinned Instagram tab the extension controls at human pace |
| **Instagram page changes** | Content scripts break when the DOM changes | Same risk as today's scripts; keep selectors in one file; fall back to the in-page JSON the site loads |
| **Encoding in browser** | WebCodecs H.264 is fast (hardware), but exact ffmpeg CRF settings don't exist | Bitrate targeting to meet < 10 MB, 30 fps, silent, 9:16; validate output with the same spec check (in JS) |
| **Browser storage limits / clearing** | IndexedDB can be cleared with browsing data | Videos live in the user's folder (File System Access), not IndexedDB; state backed up to the folder |
| **Distribution** | Chrome Web Store review may reject Instagram automation | Install as an **unpacked extension** (developer mode) from a zip in a private GitHub Release, or Chrome enterprise policy; CI builds the zip |
| **Chrome only** | No Safari/Firefox | Fine for an internal team |

## 4. AI in the browser: three levels

| Level | How | Quality vs today | Cost | Notes |
|---|---|---|---|---|
| **A. Fully local LLM** | Chrome built-in AI (Gemini Nano, Prompt API with image input) or WebLLM / transformers.js with a small vision model (1 to 4 GB download, WebGPU) | **Much lower** than Claude Sonnet for nuanced rules (generic clip, wrong hotel, heavy grading, fades) | free | Hardware-dependent (GPU, RAM, disk); M1 fine, Windows varies; model download on first run |
| **B. Hybrid (recommended)** | **Deterministic checks in browser** for most hard rejects + Claude for judgement | Same or better than today | lower than today | See below |
| **C. Claude only** | Same agents as today, called directly from the browser (Anthropic allows browser calls with the `anthropic-dangerous-direct-browser-access` header) with the user's key stored in extension storage | Same as today | same as today (~USD 0.11/hotel est.) | Key lives in the user's browser profile |

**Hybrid B detail:** run cheap local checks first, then send only survivors to Claude:
- landscape / black bars / below 720p: from video metadata and pixel rows
- dark / night: average luminance of sampled frames
- fades / transitions: luminance ramps and frame-difference spikes near start/end; scene cuts → exact cut points (better than guessing from 5 frames)
- on-screen text: text detection (OCR model in WASM, e.g. Tesseract.js or a small detector)
- faces to camera: on-device face detection (MediaPipe face detector, WASM/WebGPU)
- static shot / slideshow: low frame difference over the clip
- **Claude (or local model)** only for: category, generic vs hotel-specific, wrong hotel, ads/collabs, swimwear, heavy grading, final cut choice

This also fixes the weakness flagged in the dev plan review (5 frames can't see fades/text that appear briefly) and cuts tokens per hotel.

A fully local option (A) could be offered as "offline mode" later, after the eval set (Mo's 40 labels) shows how far it lags.

## 5. Comparison

| | Browser extension (this) | Desktop app (`DESKTOP_PLAN.md`) | Local MVP (`main`) |
|---|---|---|---|
| Install | load extension | install app (unsigned warnings) | developer setup (Docker, Supabase CLI, brew) |
| Instagram | user's real browser tab | in-app login window + cookies + yt-dlp | Chrome cookies + instaloader + yt-dlp |
| Ban risk | lowest | medium | medium |
| Multi-user | none built in | yes (shared Supabase, hotel ownership) | single user |
| Cloud | none | Supabase (DB + auth) | none (local Supabase) |
| AI | hybrid local checks + Claude, or local model | Claude (key built in) | Claude |
| Background running | needs a tab open | runs while app open | runs while Mac on |
| Effort | 8 to 12 days | 14 to 18 days | done |
| Code reuse | prompts, rules, quota, schemas, UI components, browser scripts | almost all | n/a |

## 6. Questions before deciding
1. Is multi-user coordination required (then desktop/Supabase), or can each person work independently with their own list (then extension)?
2. AI: hybrid with Claude (each user's key or one shared key in extension storage), or try fully local first?
3. Is "keep a Chrome tab open while it works" acceptable?
4. Chrome/Edge only acceptable?

## 7. If chosen: phases (sketch)
| Phase | Work |
|---|---|
| B0 spike (1.5 d) | MV3 extension: list reels from a profile tab, download one reel to a chosen folder, WebCodecs trim + encode one clip that passes the spec check |
| B1 (2 d) | IndexedDB state + job queue in an offscreen document; import; find/list/scout flow |
| B2 (2 d) | local checks (luminance, fades/cuts, text, faces, static) + Claude client + replay fixtures |
| B3 (2 d) | QC UI (reuse components), rework loop, export naming |
| B4 (1.5 d) | packaging zip + GitHub Release workflow, install guide, backup/restore |
| B5 (1.5 d) | QA on Mac + Windows, live 3-hotel run, eval comparison local vs Claude |
