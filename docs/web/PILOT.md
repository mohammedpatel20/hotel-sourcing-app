# PILOT.md — Mo's path to v0.1.0

This is the ordered list of what **only you (Mo)** can do to finish the browser app, as defined in `docs/BROWSER_APP_PLAN.md` section 11 ("Definition of done"). Do the steps in order and tick each one. Each step links to the doc that has the exact clicks. This page only adds the order, the decisions, and how to tell that a step is done.

Ground rules:
- The Anthropic key, the database password, the Supabase access token and the service-role key are typed **only** into the place the step names: the Supabase SQL editor, GitHub secrets, or your password manager. Never put them in chat, an issue, a commit or a file.
- Stop at the first step that fails. Note the step number, a screenshot, the time and the exact error text, then hand it to the developers (ORC).
- Values for this repo: the GitHub owner is `mohammedpatel20` and the repo is `hotel-sourcing-app` (private). The site will be `https://mohammedpatel20.github.io/hotel-sourcing-app/`, and its **origin** (used for the extension) is `https://mohammedpatel20.github.io`. If you choose Cloudflare Pages in step 1, use your `https://<project>.pages.dev` address everywhere instead.

---

## Step 0. Developers: merge the branch (ORC, before you start)
- [ ] All browser-app work (branch `explore/browser-app`) is committed, green in CI and **merged into `main`**.
  Why first: GitHub lists the manual workflows (`db-migrate`, `pages-deploy`) under **Actions** only once they exist on `main`. Pages also deploys only from `main`.
  Done when: Actions shows the **ci** workflow green on `main`, and **db-migrate**, **pages-deploy** and **extension-release** appear in the Actions sidebar.

## Step 1. Decide where the web app is hosted (plan section 12, item 2)
The repo is **private**. GitHub Pages for a private repo needs a paid plan. Pick one:

| option | cost | what changes |
|---|---|---|
| **A. GitHub Pro** on `mohammedpatel20` (recommended) | ~USD 4/month | nothing; all docs assume this |
| B. Cloudflare Pages | free | follow the "Alternative" in DEPLOY.md section 1. `pages-deploy.yml` is not used. The origin becomes `https://<project>.pages.dev` |
| C. Make the repo public | free | not recommended: code, docs and `data/` become public |

- [ ] Option chosen: ______
- [ ] (A) github.com -> Settings -> Billing and plans -> upgrade to Pro. Then repo -> **Settings -> Pages -> Source: GitHub Actions** (DEPLOY.md section 1).

## Step 2. Create the hosted Supabase project (plan W1.1)
Follow DEPLOY.md section 3, steps 1–4.
- [ ] supabase.com -> New project, **Pro** plan, region close to the team. Save the DB password in your password manager.
- [ ] **Authentication -> Sign In / Providers**: "Allow new users to sign up" **off**; Email provider **on**.
- [ ] **Authentication -> URL Configuration**: Site URL = `https://mohammedpatel20.github.io/hotel-sourcing-app/`. Add the same URL under **Redirect URLs**. Invite and password-reset emails send people back to this address. If the address is missing from this list, the email links will not work.
- [ ] **Authentication -> Emails -> SMTP**: set a custom sender before you invite anyone by email. The built-in sender allows only a few emails per hour.
- [ ] Note the **project ref**, the part `<ref>` in `https://<ref>.supabase.co`.

## Step 3. GitHub variables and secrets
Repo -> **Settings -> Secrets and variables -> Actions**. The table in DEPLOY.md section 2 has the exact names and where each value comes from.
- [ ] Variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (the **anon/publishable** key, never the service key), `SUPABASE_PROJECT_REF`, `EXT_PAGES_ORIGIN` = `https://mohammedpatel20.github.io` (exact: no path, no trailing slash, lowercase).
- [ ] Secrets: `SUPABASE_ACCESS_TOKEN` (supabase.com -> Account -> Access Tokens) and `SUPABASE_DB_PASSWORD`.
- [ ] Optional secret: `SUPABASE_SERVICE_ROLE_KEY`. With it, each extension release automatically tells the web app that a new version exists. Without it, you run one SQL line per release (RUNBOOK_WEB.md "Extension update"). It lives **only** in GitHub secrets.

## Step 4. Create the database schema (`db push` through the db-migrate workflow)
- [ ] Actions -> **db-migrate** -> Run workflow, with `dry_run` **ticked**. The log lists every file in `supabase/migrations/`. The last one is `20261210000002_poster_b64_check.sql`, or a later one if more were added.
- [ ] Run again with `dry_run` **unticked**. Done when it is green and "Migration list" shows every migration as applied (Local = Remote).
- [ ] Dashboard -> **Database -> Extensions**: `pg_graphql` is **off**. Also Settings -> API: `graphql_public` is not among the exposed schemas. If the workflow failed on `drop extension pg_graphql`, turn GraphQL off in the dashboard, then report it. Do not edit the migration yourself. Background: DATA.md "GraphQL is off".

## Step 5. One-time SQL: app version row and Anthropic key
- [ ] Anthropic Console: create a **dedicated** key for this app, in a workspace with a monthly **spend limit** (your expected monthly budget + 20 %) and an email alert (DEPLOY.md section 3, step 7).
- [ ] Supabase -> **SQL editor**: run the two `insert` statements from DEPLOY.md section 3, step 6. Type the key directly into the editor.
- [ ] Check (SQL editor): `select name, length(value) from public.app_secrets;` shows `anthropic_api_key` with a length around 100, and `select * from public.app_meta;` shows one row.

## Step 6. First admin
Follow DEPLOY.md section 4. The **first** user created in the project becomes the active admin automatically.
- [ ] Authentication -> Users -> Add user -> **Create new user**: your email, a strong password, "Auto confirm user" ticked.

## Step 7. Deploy the web app (plan W6.4)
- [ ] Actions -> **pages-deploy** -> Run workflow (it also runs on every push to `main`). Done when it is green and the run shows the page URL.
- [ ] Open `https://mohammedpatel20.github.io/hotel-sourcing-app/` and log in. Open the **Team** page: it shows you as admin. Open DevTools -> Console: no red CSP errors (DEPLOY.md section 7).

## Step 8. Release the extension (plan W6.4)
DEPLOY.md section 5. A release build trusts **only** `EXT_PAGES_ORIGIN` (plus `EXT_EXTRA_ORIGINS`). It **never** trusts localhost (review M2). A release zip therefore does not work with a local `localhost:3200` web app; for that you need a developer build (`build --dev`).
- [ ] `apps/extension/package.json` version is `0.1.0` (or the version you want). Tag and push from `main`: `git tag ext-v0.1.0 && git push origin ext-v0.1.0`. The tag must equal `ext-v<package version>`.
- [ ] Actions -> **extension-release** is green, and Releases shows `hsa-extension-0.1.0.zip`.
- [ ] If you did not set `SUPABASE_SERVICE_ROLE_KEY`: run the `app_meta` SQL from RUNBOOK_WEB.md "Extension update".
- [ ] On your Mac: install the zip by following EXTENSION_INSTALL.md (Load unpacked, ID `fohmobnmgijkpiplkbppnbhgdpdncook`, pick the folder, log into Instagram). In the web app, **Settings** shows: extension connected, version 0.1.0, H.264 yes, folder ready, Instagram yes.

## Step 9. Invite the team
- [ ] For each member, Supabase -> Authentication -> Users -> **Add user**. There are two ways:
  - **Send invitation** (needs the SMTP and redirect URL from step 2). They click the email link, land on the app's "set password" page and choose a password.
  - **Create new user** with "Auto confirm" ticked. You send them the password privately. Use this if email is not set up.
- [ ] In the web app's **Team** page, each new member appears as **inactive**. Set their role (sourcer, or reviewer) and tick **Active**.
- [ ] Each member needs read access to the GitHub repo to download the release zip, or you send them the zip. Each member installs the extension (step 8) in their own Chrome, with their own Instagram account and their own folder.

## Step 10. Live tests (plan W6.1; the automated suites cannot do this part)
Use `docs/web/QA_CHECKLIST.md` on the **Pages URL** with the **release** extension.
- [ ] Sections 0–5 on the **Mac**: one real hotel end to end.
- [ ] Section 6 on a **Windows** Chrome (plan section 12, item 5).
- [ ] Section 7, "Pilot scale": **3 hotels**, **two users in parallel** (Mac + Windows), no overwriting.
- [ ] Upload one export folder to the Client Portal and confirm it accepts the file names `{HotelName}_{Category}_{NN}.mp4` + `submission.csv` (plan section 12, item 1, "D3").

## Step 11. Cost check (plan W6.2, part 1)
- [ ] After step 10, run the cost report from a terminal in the repo. It is read-only and signs in as you (the full command is in RUNBOOK_WEB.md "LLM cost"):
  `SUPABASE_URL=https://<ref>.supabase.co SUPABASE_KEY=<anon key> HSA_EMAIL=<you> HSA_PASSWORD=<your password> pnpm exec tsx scripts/ops/cost-report.ts`
- [ ] Done when it prints "No hotel over $0.5000" and a plausible "avg per exported hotel" (expected: cents). For any hotel that is flagged, send the output to ORC.

## Step 12. Quality eval with your labels (plan W6.2, part 2)
- [ ] Fill `eval/reels.labels.csv` (40 template rows; more is better, at least 10 per reject type) by following `eval/reels.labels.schema.md` and `eval/README.md` "How Mo fills labels". Use reels from the pilot hotels. Codes and labels only, never videos.
- [ ] Hand the file to the developers. They run `pnpm exec tsx eval/run.ts --agent inspector` (the report lands in `eval/reports/`) and the with/without local checks comparison.
  Open item (developers): `eval/run.ts` calls the MVP worker's agents today. The browser pipeline's local checks (`packages/media-web`) are not part of it yet, so the comparison needs a small eval extension first.
- [ ] Done when you have read the report, and the reject recall on text / logo / stacked / faces is acceptable to you (target >= 85 %, see `eval/README.md` "Targets").

## Step 13. Sign-off
- [ ] Every row of plan section 11 is ticked: Install (step 8, 10), Team (9, 10), Pipeline + Delivery (10), Quality (10, 12), Cost (11), Security (REV pass: `docs/web/reviews/wave1-review.md`; all findings resolved). ORC tags the web app `v0.1.0`.

After go-live, day-to-day work follows `docs/web/RUNBOOK_WEB.md`: starting processing, Instagram pauses, folder permission, key rotation, backups.
