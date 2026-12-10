# Hotel Sourcing App

AI-assisted hotel video sourcing with a quality-check dashboard.

- `docs/DEV_PLAN.md`: development plan for the cloud app (AI agents + QC dashboard).
- `scripts/`: local scripts for the current manual workflow (Instagram, ffmpeg, Sheets, Drive, handbook PDF). Start with `scripts/README.md`.
- `data/`: batch 1 hotel list, Instagram check results, and the sourcing rules (`rules.json`).

Confidential: never put the client's name in code, data or commits.

## Browser app
Static web app (`apps/webapp`, GitHub Pages) + unpacked Chrome extension (`apps/extension`) + hosted Supabase. Plan: `docs/BROWSER_APP_PLAN.md`; agent context: `docs/web/CONTEXT_WEB.md`.
- Deploy / one-time setup: `docs/web/DEPLOY.md` · daily ops and troubleshooting: `docs/web/RUNBOOK_WEB.md` · extension install: `docs/web/EXTENSION_INSTALL.md` · Mo's pilot checklist to v0.1.0: `docs/web/PILOT.md`
- Workflows: `ci.yml` (checks, unit, integration on a runner-local Supabase, e2e, media tests), `pages-deploy.yml` (main -> Pages), `extension-release.yml` (tag `ext-v*`), `db-migrate.yml` (manual).
