# QA_CHECKLIST.md — live manual check of the browser app (Mo)

What the automated suites already cover (no need to repeat by hand): login/redirects, import, the full pipeline with a **mock** extension and synthetic LLM, QC (approve / needs editing -> v2 / reject -> replacement), export names + CSV, sourcer2 read-only view, admin reassign (`apps/webapp/e2e/`), and the real extension loading + "connected / no folder" in Settings (`e2e/extension.spec.ts`). What only you can check: **real Instagram, real folder writes, real encoding, real Claude, Windows**.

Rules: use your own Instagram account (accepted), one real hotel only, stop at the first red item and note it (screenshot + what you clicked + time). Never paste the API key or the service key anywhere except where the steps say.

## 0. Prepare (10 min)
- [ ] Chrome 116+ (Mac first, Windows later). `chrome://version` -> note the version.
- [ ] Web app URL ready (local `http://localhost:3200` with `VITE_BRIDGE=extension`, or the GitHub Pages URL once OPS deployed it).
- [ ] Extension build matches the URL: local needs a dev build (`pnpm --filter @hsa/extension build --dev`; release builds do not trust localhost); the Pages URL needs the release zip built with `EXT_PAGES_ORIGIN=https://<owner>.github.io`. Wrong build = Settings shows the extension as missing.
- [ ] Your account exists and is **active** (admin activates new users in Team). Sign in -> you land on Hotels.
- [ ] Admin has stored the real Anthropic key in `app_secrets` (`anthropic_api_key`) if you want live AI; with the placeholder `replay-mode` the AI steps are synthetic (still useful for a dry run).

## 1. Load the extension (unpacked)
- [ ] `chrome://extensions` -> Developer mode -> Load unpacked -> folder containing `manifest.json`.
- [ ] Card shows ID `fohmobnmgijkpiplkbppnbhgdpdncook`, no red "Errors" button.
- [ ] Web app Settings -> Extension: **connected**, version shown, H.264 encoding **yes**.
- [ ] Banner "Choose the folder on your computer" is shown (expected before step 2).

## 2. Pick the folder
- [ ] Settings -> "Open extension settings" opens the extension page.
- [ ] Choose folder -> create `HotelSourcing` (Documents). Choose **Allow on every visit**.
- [ ] Back in the web app (within seconds): Working folder **yes** + folder name; banner gone.
- [ ] Restart Chrome -> folder still ready (or a "Reconnect folder" button that works in one click; downloads and cuts continue meanwhile).

## 3. Log into Instagram
- [ ] Open https://www.instagram.com/ in the same Chrome profile and log in with your account.
- [ ] Web app Settings -> Instagram **yes** after a refresh; worker card shows "online", IG requests today `0 / 300`.

## 4. One real hotel, end to end
- [ ] Hotels -> Import -> paste one line: `hotel_id,hotel_name,city,country,ig_hint` + a real hotel you know has reels (ig_hint optional). Result: Inserted 1.
- [ ] Press **Start**. The bottom line says what is happening now. Keep the tab open (do not close or sleep the laptop).
- [ ] A pinned background Instagram tab appears; actions are slow (3–6 s apart) — expected.
- [ ] Hotel goes finding -> listing -> scouting -> sourcing -> reviewing (refresh Hotels). Right IG account found? (check the @handle link)
- [ ] Folder: `raw/<hotelId>/*.mp4` appear, then `clips/<hotelId>/*_v1.mp4`.
- [ ] Open a clip file in a player: portrait 720x1280, silent, < 30 s, < 10 MB, plays smoothly, no text/logo/black bars.
- [ ] Hotel detail: clips play inside the page (select a card). Try A / E / R / 1-5 / H / I / M / J / K keys. **Approve** is refused until the three checks (right hotel, IG handle verified, video matches the hotel) are ticked.
- [ ] Approve a few; **Needs editing** one with a clear remark -> a `v2` card appears within a minute or two and the cut changed as asked.
- [ ] **Reject** one with a reason -> a replacement clip (different reel) appears in the same slot.
- [ ] Jobs page: no red failed jobs (if any: note type + error text). "Updated" column shows seconds/minutes ago.
- [ ] Press **Export** (confirm if clips are still pending). Folder `export/<HotelID> - <Hotel Name>/` contains `<Hotel Name>_<category>_01.mp4` ... and `submission.csv`; CSV opens in Excel/Numbers with one row per clip (file name, reel URL, category, the three checks = yes, rating, notes).
- [ ] Hotel status **exported**; `raw/<hotelId>/` is deleted.
- [ ] Jobs page / Hotels: LLM cost shown (live mode) and plausible (cents per hotel).
- [ ] Press **Stop**; status bar goes back to "Processing stopped".

## 5. Safety behaviour (quick)
- [ ] Open the web app in a second tab while processing: the second tab says it runs in another tab and does not double-process.
- [ ] Log out of Instagram mid-run: banner "Not logged into Instagram", Instagram jobs pause, non-IG jobs continue; log back in -> resumes.
- [ ] A second user (sourcer2) opening your hotel sees posters + "QC on owner's computer" and cannot QC.
- [ ] If Instagram ever shows a challenge/captcha: Settings shows Instagram paused ~3 h. Solve it in the IG tab; do not keep retrying.

## 6. Windows (same steps 1–4, short)
- [ ] Chrome on Windows 10/11: load unpacked (same ID), pick a folder under `Documents`, log into Instagram.
- [ ] One hotel end to end; check file names in Explorer (no odd characters), `submission.csv` opens in Excel with correct columns and accents.
- [ ] H.264 encoding **yes** in Settings (if **no**: note GPU/driver; clip cutting cannot work on that machine).
- [ ] Encode speed: note roughly how long a hotel's 10 clips took.

## 7. Pilot scale (plan W6.1 / W6.2, on the deployed Pages URL)
Do this after 1–6 pass once. Two people (or you on two machines with two logins), each with their own Instagram account, folder and login.
- [ ] Mac user A and Windows user B each import **their own** hotels (A: 2 hotels, B: 1 hotel = 3 total, different portal IDs) and press **Start** at the same time.
- [ ] Hotels page "Mine": each sees only their own hotels under Mine; "All" shows all 3 with the right owner.
- [ ] Neither user's folder gets the other's files (`raw/`, `clips/` contain only own hotel IDs). Jobs page "my hotels" lists only own jobs.
- [ ] B opens one of A's hotels: posters only, "QC on owner's computer", QC buttons disabled.
- [ ] Both finish QC and export. All 3 export folders complete; every clip passes the spec (720x1280, silent, < 30 s, < 10 MB).
- [ ] Admin: Team page reassign is **not** needed for this test (do not reassign while jobs run).
- [ ] Costs: run `scripts/ops/cost-report.ts` (RUNBOOK_WEB.md "LLM cost"). Every exported hotel < USD 0.50 ("No hotel over $0.5000"); note the average per exported hotel.

## Report back
For each red item: step number, screenshot, time, hotel ID. Logs: `chrome://extensions` -> extension -> "service worker" -> Inspect -> Console (copy the last lines), and the web app tab's DevTools Console.
