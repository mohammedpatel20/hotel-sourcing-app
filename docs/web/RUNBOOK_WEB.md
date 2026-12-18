# Runbook: browser app (daily operations)

Setup and deploys: `docs/web/DEPLOY.md`. Extension install/update: `docs/web/EXTENSION_INSTALL.md`. Tables/RPCs: `docs/web/DATA.md`.
SQL below runs in the hosted project's **Supabase dashboard -> SQL editor** (as the owner). Never paste keys into chat or files.

## Daily: start processing
1. Chrome (the profile where the extension is installed and Instagram is logged in) -> open the web app, log in.
2. If something is shown at the top, press its button (log in to Instagram, reconnect folder...). Nothing shown = all good.
3. Bottom line -> **Start** (it stays on across reloads, and adding a hotel starts it too). The line always says what is happening now; each hotel shows its step, one sentence and its next button.
4. **Keep that tab open** (it may be in the background; don't close or discard it). Processing runs only while it is open, only one tab per user processes (a second tab waits). Laptop sleep pauses it; jobs that were running are re-queued automatically after a few minutes.
5. Leave the pinned Instagram tab the extension opened alone (don't log out, don't navigate it).
6. End of day: **Pause**, or just close the tab.

## Instagram paused
Shown as "Instagram paused (challenge|rate_limited) until HH:MM" and in Settings/worker card "IG resumes in".
- Cause: Instagram showed a checkpoint/captcha (IG_CHALLENGE) or "try again later" (IG_RATE_LIMITED). IG jobs pause **3 h** for that user; other jobs (cuts, LLM) continue.
- Action: open the Instagram tab, solve any checkpoint, browse normally for a minute. Then wait for the pause to end. Don't use another account; don't raise the budget to "catch up".
- Resume early (only after the challenge is solved): the admin runs in the SQL editor
  `update public.workers set ig_paused_until = null, ig_status = 'unknown' where user_id = (select id from auth.users where email = 'USER@EXAMPLE');`
  then the user reloads the web app tab (the tab also keeps the pause in memory until reload).
- Repeated challenges on the same account (2+ a day): lower that user's daily budget (default 300; Settings only shows it, users cannot change it since review L2) and tell the team. Admin, SQL editor:
  `update public.workers set daily_budget = 150 where user_id = (select id from auth.users where email = 'USER@EXAMPLE');`
  (A browser that registers later starts at 300 again; re-run the update if the user adds a new Chrome profile/machine.)
- "Instagram logged out in this browser": log in at instagram.com in the same Chrome profile; status clears on the next check (~15 s).

## Instagram account not found
The hotel says "Couldn't find the Instagram account" when the search gives nothing usable. Paste the account (@name or profile link) in the box on that hotel; work continues from there. Giving the account when adding the hotel skips the search.

## Folder permission lost
"Chrome disconnected your folder". Work continues in the extension's own storage; only the export waits.
- Web app -> **Reconnect folder** -> in the panel **Reconnect folder**, choose **Allow on every visit**. Clips made meanwhile are copied in.
- If the folder was moved/renamed: choose it at its new place. Files already there are reused (downloads are idempotent).
- If the folder was deleted: choose a new empty folder; the affected hotels need their reels re-downloaded (retry their failed jobs on the Jobs page).

## Extension update
- Web app shows "extension update available" (from `app_meta.latest_ext_version`) or "extension too old" (`min_ext_version`, blocks processing).
- Each user: download the zip from the GitHub Release, unzip **over the same folder**, `chrome://extensions` -> reload icon on the card. ID, folder choice and portal setting are kept. Then reload the web app tab.
- If the release workflow did not update `app_meta` (no `SUPABASE_SERVICE_ROLE_KEY` secret):
  `update public.app_meta set latest_ext_version = '0.1.1', ext_download_url = 'https://github.com/<owner>/<repo>/releases/tag/ext-v0.1.1' where id = 1;`
- Force everyone up (breaking protocol change): also `set min_ext_version = '0.1.1'`.

## Rotate the Anthropic key
1. Anthropic Console -> create a new key in the same workspace (spend limit stays on the workspace).
2. SQL editor (type the key here only): `update public.app_secrets set value = 'NEW-KEY' where name = 'anthropic_api_key';`
3. Everyone reloads the web app tab (the key is read once after login and held in memory).
4. Revoke the old key in the Console. Check the next LLM jobs succeed (Jobs page; `events` kind `llm_call`).
Suspected leak: revoke first (processing then fails with auth errors until step 2/3), then rotate. Never put the key into GitHub, `.env` files, chat or tickets.

## Reassign a hotel
Admin -> **Team** page -> assign hotel to another user (`web_assign_hotel`). Notes:
- Reels/clips live on the **old owner's disk**. The new owner sees posters but must re-download/re-cut to QC or export (retry the jobs on the Jobs page, or ask the old owner to finish the export first).
- Reassign only hotels whose jobs are not running (Jobs page: none "running" for that hotel), else the old owner's tab may finish one more job.
- Deactivating a user (Team page) stops their processing at the next claim; reassign their open hotels.

## LLM cost
Jobs page shows your own LLM cost (`user_costs`), Hotels shows cost per hotel. Team-wide report (per hotel, per user, per agent, average per exported hotel, hotels over USD 0.50), read-only, from any machine with the repo:
`SUPABASE_URL=https://<ref>.supabase.co SUPABASE_KEY=<anon key> HSA_EMAIL=<your login> HSA_PASSWORD=<your password> pnpm exec tsx scripts/ops/cost-report.ts [--since 2026-12-01] [--json]`
(type the password in your own terminal only; local stack: `set -a; eval "$(supabase status -o env)"; set +a` then run it without the variables). Replay/synthetic calls count as calls with cost 0 (column `live`). A hotel over the limit: check its Jobs for repeated inspect/revise retries.

## Backups
- Supabase Pro takes daily backups (Dashboard -> Database -> Backups; point-in-time restore is a paid add-on).
- Own copy before risky changes (migrations, bulk edits), from a machine with the Supabase CLI and Docker:
  `supabase login` (once), `supabase link --project-ref <ref>` (once), then `scripts/ops/web-backup.sh`
  -> `backups/web-<timestamp>/{schema,data}.sql.gz` (gitignored). `app_secrets` is excluded (re-enter the key after a restore). Store copies somewhere private; they contain team emails and all hotel data.
- Restore = new project + `psql` of schema then data, or ask Supabase support for a PITR. Test a restore once into a scratch project.
- Videos are not in the database; final exports are in each user's folder `export/...` (and the Client Portal after upload).

## Migrations
Merge to `main` -> Actions -> **db-migrate** -> Run with `dry_run` first, read the list, run again without it. Take a backup first. The workflow never seeds.

## Troubleshooting by bridge error code
Error codes come from the extension (`packages/ig-bridge` `BridgeErrorCode`); they show on the Jobs page (last error) and in `events`.

| Code | Meaning | What to do |
|---|---|---|
| `BAD_REQUEST` | Message failed validation (web app and extension versions disagree) | Update the extension to the latest release and reload the tab. Persists: report with the job id. |
| `FORBIDDEN_ORIGIN` | Web app origin not in the extension's allow-list | Extension was built for another origin (EXT_PAGES_ORIGIN). Install the current release; if the site moved (custom domain), cut a new release (DEPLOY.md section 6). |
| `NO_FOLDER` | No folder chosen or permission lost | "Folder permission lost" above. Job waits, no attempt used. |
| `IG_NO_TAB` | Could not open/find the Instagram tab | Don't close the pinned Instagram tab; allow pop-ups/tabs; retry. Reload the extension if it repeats. |
| `IG_LOGGED_OUT` | Instagram session missing | Log into instagram.com in the same Chrome profile. |
| `IG_CHALLENGE` | Checkpoint/captcha | Solve it in the Instagram tab; IG jobs pause 3 h ("Instagram paused"). |
| `IG_RATE_LIMITED` | 429 / "try again later" | Wait out the 3 h pause; consider a lower daily budget (SQL in "Instagram paused"). |
| `IG_NOT_FOUND` | Account/reel missing or private | Not retried. Check the hotel's Instagram handle; the pipeline picks another reel. |
| `PARSE_FAILED` | Instagram page/JSON shape changed | Retry once later; if many jobs fail with it, Instagram changed something: report (extension fix + release needed). |
| `NOT_DOWNLOADED` | Inspect/cut before download, or raw file cleaned/moved | Retry the job (re-downloads). Check the folder wasn't moved or emptied. |
| `MEDIA_UNSUPPORTED` | WebCodecs config unsupported (no H.264 encoder) | Use up-to-date Google Chrome (not Chromium/other browsers); Settings shows "no H.264" banner. Update the OS/GPU drivers; try another machine. |
| `SPEC_FAILED` | Clip over size limit after all bitrate steps | Usually a very noisy source; the pipeline replaces the reel. Repeats on many clips: report with job ids. |
| `PORTAL_NO_TAB` | "Import from Client Portal" without the portal tab open | Open the portal hotel list in a tab (portal URL saved in extension settings), then import again. |
| `INTERNAL` | Unexpected extension error | Retry. Repeats: `chrome://extensions` -> the extension -> "service worker" / "offscreen" links -> Console, copy the error, report. |

Other symptoms:
| Symptom | Fix |
|---|---|
| "Extension not found" banner | Extension not installed/enabled in this Chrome profile, or wrong ID (must be `fohmobnmgijkpiplkbppnbhgdpdncook`). Reinstall from the release zip. |
| Status bar says another tab is processing | Close other tabs of the web app (same user); only one processes. |
| Jobs stuck "running" | The tab that ran them closed; they re-queue after a few minutes automatically. |
| Login fails for a new member | User must be created in Supabase Auth (signup is off) and activated on the Team page. |
| LLM jobs fail "anthropic api key not loaded" | `app_secrets.anthropic_api_key` missing or still `replay-mode`; set it (Rotate section), reload. |
| LLM jobs fail 401/403 | Key revoked/invalid: rotate. 429/"credit"/spend-limit errors: raise the Console spend limit or wait for the month to reset. |
| Site shows old version after deploy | Hard reload (Cmd/Ctrl+Shift+R); Pages caches for ~10 min. |
| CSP errors in the console | Site was built with a different `VITE_SUPABASE_URL` than the one it calls: fix the repo variable and re-run pages-deploy. |
