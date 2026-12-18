# Deploying the browser app (one-time setup, for Mo)

Owner checklist (order of all one-time steps, live tests, cost check, eval): `docs/web/PILOT.md`.

What goes where:
- **Web app** (static files) -> GitHub Pages, built by `.github/workflows/pages-deploy.yml` on every push to `main`.
- **Database + logins** -> a hosted Supabase project; schema applied by `.github/workflows/db-migrate.yml` (manual).
- **Extension** -> a zip on a GitHub Release, built by `.github/workflows/extension-release.yml` when you push a tag `ext-v<version>`.
- **Anthropic key** -> one row in the database table `app_secrets`. Never in GitHub, never in chat, never in git.

CI (`.github/workflows/ci.yml`) runs on every push/PR and uses only a throwaway local Supabase inside the GitHub runner.

## 1. GitHub plan and Pages
1. GitHub Pages on a **private** repo needs a paid plan (Pro for a personal account, Team for an org). On the free plan Pages only works for public repos.
   Alternative without a paid plan: Cloudflare Pages (free; connect the repo or upload `apps/webapp/dist`). Build command `pnpm install --frozen-lockfile && pnpm --filter @hsa/webapp build`, output `apps/webapp/dist`, same `VITE_*` values as below but `VITE_BASE=/`. Then use the Cloudflare origin (`https://<project>.pages.dev`) wherever this guide says `EXT_PAGES_ORIGIN`. `pages-deploy.yml` is then unused.
2. Repo -> **Settings -> Pages -> Build and deployment -> Source: GitHub Actions**.
3. The site will be at `https://<owner>.github.io/<repo>/` (the workflow sets `VITE_BASE=/<repo>/` from the repo name). The origin, for the extension, is just `https://<owner>.github.io` (lowercase owner, no path).
4. Note: a Pages site is reachable by anyone who knows the URL, even for a private repo on Pro. That is fine: the bundle contains only the Supabase URL + anon key (public by design), and nothing works without an invited login (RLS).

## 2. Repository variables and secrets
Repo -> **Settings -> Secrets and variables -> Actions**.

| Name | Kind | Used by | Value |
|---|---|---|---|
| `VITE_SUPABASE_URL` | variable | pages-deploy, extension-release | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | variable | pages-deploy | Supabase -> Project Settings -> API -> **anon / publishable** key (public). The workflow refuses a service-role/secret key. |
| `VITE_EXTENSION_ID` | variable (optional) | pages-deploy | defaults to `apps/extension/EXTENSION_ID` (`fohmobnmgijkpiplkbppnbhgdpdncook`) |
| `EXT_PAGES_ORIGIN` | variable | extension-release | exact web app origin (no path, no trailing slash). Defaults to `https://<owner>.github.io`, the GitHub Pages origin. |
| `EXT_EXTRA_ORIGINS` | variable (optional) | extension-release | comma list of more exact origins (custom domain) |
| `SUPABASE_PROJECT_REF` | variable | db-migrate | the project ref (the `<ref>` in the URL) |
| `SUPABASE_ACCESS_TOKEN` | **secret** | db-migrate | supabase.com -> Account -> Access Tokens -> new token "github-db-migrate" |
| `SUPABASE_DB_PASSWORD` | **secret** | db-migrate | the database password chosen when creating the project |
| `SUPABASE_SERVICE_ROLE_KEY` | **secret** (optional) | extension-release | service_role / secret key. Used only to bump `app_meta.latest_ext_version` after a release. **Lives only in GitHub secrets**: never in the web app, the extension, `.env` files you share, or chat. Without it that step is skipped and you bump the version by SQL (RUNBOOK_WEB.md). |

Variables are visible to anyone with repo read access; that is intended (they end up in the public bundle anyway). Secrets are write-only.

## 3. Hosted Supabase project
1. supabase.com -> New project (Pro plan; region close to the team). Save the DB password in your password manager (also as the `SUPABASE_DB_PASSWORD` secret).
2. **Authentication -> Sign In / Providers**: turn **off** "Allow new users to sign up". Keep Email provider on (password login). Turn off "Confirm email" or confirm users when you create them.
3. **Authentication -> URL Configuration**: Site URL = `https://<owner>.github.io/<repo>/` (with the trailing slash). Redirect URLs: add exactly `https://<owner>.github.io/<repo>/` (and your custom domain URL / Cloudflare Pages URL if used). "Forgot password?" sends `redirectTo = <page origin> + <VITE_BASE>`; a URL that is not in this list is silently replaced by the Site URL.
4. **Authentication -> Emails -> SMTP**: set a custom SMTP sender (the built-in one is rate-limited to a few mails/hour and only for team addresses). Needed for invites and password-reset mails (section 4a).
   **Authentication -> Emails -> Templates** (recommended): the default templates work (they land on `<site>/#access_token=...`, which the app consumes before its router starts). For links that also work when opened in another browser and are not eaten by mail scanners that pre-open links, change the link in **Invite user** to `{{ .SiteURL }}?token_hash={{ .TokenHash }}&type=invite` and in **Reset password** to `{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=recovery`. Both shapes are handled by `apps/webapp/src/lib/auth-link.ts` and open `#/set-password`.
5. Set the variables/secrets of section 2, then **Actions -> db-migrate -> Run workflow** with `dry_run` ticked: check the list of migrations in the log. Run again with `dry_run` unticked to apply. It never runs `seed.sql` / `seed_web.sql`.
6. **SQL editor** (dashboard, logged in as you), run once:
   ```sql
   insert into public.app_meta (id, min_ext_version, latest_ext_version, ext_download_url, min_app_version)
   values (1, '0.1.0', '0.1.0', null, '0.1.0') on conflict (id) do nothing;
   insert into public.app_secrets (name, value) values ('anthropic_api_key', 'PASTE-KEY-HERE')
   on conflict (name) do update set value = excluded.value;
   ```
   Type the key directly into the SQL editor. Never paste it into chat, an issue, a commit, a GitHub variable/secret or a file. Use a **dedicated** Anthropic key for this app.
7. Anthropic Console -> the key's workspace -> **Limits**: set a monthly **spend limit** (e.g. the expected monthly budget + 20 %), and an email alert.
8. Database -> Backups: Pro includes daily backups; also see `scripts/ops/web-backup.sh` (RUNBOOK_WEB.md).

## 4. First admin user
The **first** user created in the project becomes `admin` and active automatically (trigger `handle_new_user`); every later user is an inactive `sourcer` until an admin activates them.
1. Authentication -> Users -> **Add user -> Create new user**: your email + a strong password, tick "Auto confirm user". This is the admin.
2. Push to `main` (or Actions -> pages-deploy -> Run workflow), open the site, log in. Team page shows you as admin.
3. Each team member: see 4a.

## 4a. Inviting team members and password resets
1. Supabase -> Authentication -> Users -> **Add user -> Send invitation** -> their email. (The Team page has a short guide and a link to this dashboard page.)
2. They click the mail link -> the app opens **Set password** (`#/set-password`), they choose a password (min 8 characters).
3. They are now an **inactive** `sourcer`: the app tells them to wait. You open **Team** (inactive users are listed first, highlighted, with an "inactive" badge), set the role and tick **Active**. They reload and can work.
4. Forgotten password: **Forgot password?** on the sign-in page mails a reset link (same Set password screen). As admin you can also use Users -> "Send password recovery". Expired/used links show "Link not valid" with a pointer to request a new one.
5. Fallback without SMTP: Add user -> Create new user (auto confirm) and send the password privately; they can change it later via Forgot password.
6. Local dev: mails go to mailpit (http://127.0.0.1:55324). Local GoTrue only redirects to the host of `site_url` in `supabase/config.toml` (127.0.0.1), so a reset mail requested from `http://localhost:3200` links to the MVP Site URL; open the app via `http://127.0.0.1:3200` or paste the `#access_token=...` part after the app URL. e2e: `apps/webapp/e2e/auth-links.spec.ts`.

## 5. Release the extension
1. Only for a custom domain: set `EXT_PAGES_ORIGIN` (section 2); by default the release trusts `https://<owner>.github.io`.
2. Bump `"version"` in `apps/extension/package.json` if needed, merge to `main`, then tag and push:
   `git tag ext-v0.2.2 && git push origin ext-v0.2.2` (tag must equal `ext-v<package version>`, else the workflow stops).
3. The workflow builds, checks the extension ID is still `fohmobnmgijkpiplkbppnbhgdpdncook` (it comes from the committed **public** key `apps/extension/manifest.key.pub`; no private key is needed for unpacked installs), checks the origin is in `externally_connectable`, zips `dist/` and creates a Release with `hsa-extension-<version>.zip`. On a private repo the Release and its download are visible only to people with repo access, so each team member needs read access to the repo (or you send them the zip).
4. If `SUPABASE_SERVICE_ROLE_KEY` is set, `app_meta.latest_ext_version` and `ext_download_url` are updated, and the web app shows "extension update available" to everyone on an older version. Otherwise run the SQL in RUNBOOK_WEB.md.
5. Install on each machine: docs/web/EXTENSION_INSTALL.md.

## 6. Tighten the extension origin
The extension accepts messages only from exact origins baked in at build time: `EXT_PAGES_ORIGIN` (+ `EXT_EXTRA_ORIGINS`). `http://localhost:3200`/`:3201` are added only for dev builds (`--dev` or `EXT_DEV_ORIGINS=1`); release builds never trust localhost (review M2).
- Use the real origin only (`https://<owner>.github.io`), never a wildcard (`*.github.io` is rejected by Chrome and would let any Pages site talk to the extension).
- `https://<owner>.github.io` covers every Pages site of that owner. If the owner has other Pages sites, consider a custom domain for this app (Pages -> Custom domain, e.g. `app.example.com`), set `EXT_PAGES_ORIGIN=https://app.example.com`, add the domain's origin to Supabase redirect URLs, and release a new extension version.
- When the origin changes, cut a new extension release and have everyone update; the old build will no longer connect.

## 7. Checks after the first deploy
- Site loads at `https://<owner>.github.io/<repo>/`, login works, no CSP errors in DevTools console.
- Settings page: extension connected, version = latest, folder ready, Instagram logged in.
- One small hotel end to end (import -> processing -> QC -> export) before the team starts.
