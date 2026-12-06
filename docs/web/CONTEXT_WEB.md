# CONTEXT_WEB.md — browser app (every agent reads this + docs/CONTEXT.md sections "Business rules", "Logging standard", "Working rules", "Machine safety")

Plan: `docs/BROWSER_APP_PLAN.md` v1.1 (read sections your ticket names). Branch `explore/browser-app`. Never write the client's name anywhere.

## Shape
- `apps/webapp` — static React (Vite 8, React 19, react-router 8 **HashRouter** for GitHub Pages, Tailwind 4). Brain: UI, Supabase (anon key + user session), job orchestrator, Claude calls (browser, `dangerouslyAllowBrowser: true`), export list + CSV. Dev: `pnpm --filter @hsa/webapp dev` -> http://localhost:3200.
- `apps/extension` — Chrome MV3, unpacked. Media engine: Instagram in the user's own tab, local folder (File System Access), WebCodecs via `@hsa/media-web` in an **offscreen document**. Build: `pnpm --filter @hsa/extension build` -> `apps/extension/dist/` (load unpacked).
- `packages/ig-bridge` — **CONTRACT**: zod message protocol web app <-> extension (`src/protocol.ts`). Frozen; change = note in HANDOFF open issues + ORC approval.
- `packages/media-web` — WebCodecs probe/frames/contact sheets/local checks/cut+encode/spec check, using `mediabunny`. API contract in `src/api.ts`.
- `packages/shared` — reuse rules.ts, schemas, prompts. Browser code imports subpaths only (`@hsa/shared/rules`, `@hsa/shared/schemas`, `@hsa/shared/prompts/...`), never the root index (pulls pino/node).
- Supabase: same local stack as the MVP (API http://127.0.0.1:55321, Studio :55323). Keys: `supabase status -o env`. Hosted project comes later (W1.1 OPS, needs Mo).

## Rules specific to the browser app
- No service-role key in webapp or extension code. Ever. Tests may use it (tests/ only).
- No edge functions. All server logic = SQL functions + RLS.
- Anthropic key: read from `app_secrets` (name `anthropic_api_key`) after login, kept in memory only. Never log it.
- Raw reels never leave the extension. Only JSON + small JPEGs (base64) cross the bridge; clips cross only for QC playback (`clip.read` chunks).
- Logging: webapp uses `apps/webapp/src/lib/log.ts` (`createLogger`); extension uses an equivalent `apps/extension/src/log.ts` (EXT writes it, same shape). Bind `hotelId`, `jobId`, `jobType`, `clipId`, `kind` when known; `durationMs` on every bridge call, IG request, encode, LLM call. LLM calls also write an `events` row kind `llm_call` with model/tokens/costUsd.
- Instagram pace: min 3–6 s between IG page actions, daily budget per user (`workers.daily_budget`, default 300), breaker on IG_CHALLENGE / IG_RATE_LIMITED (pause IG jobs 3 h).
- Tests never hit live Instagram or live Claude. Media tests run in real Google Chrome (`channel: "chrome"`; Playwright's bundled Chromium lacks H.264).
- Ports: webapp dev 3200, preview 3201. Don't stop anything else on the machine.

## Commands
`pnpm -r typecheck` · `pnpm test` (vitest unit) · `pnpm test:integration` (local Supabase) · `pnpm lint`
Allowed deps are already installed (see each package.json). Need another? Write it in HANDOFF open issues and stop that sub-task; do not `pnpm add`.

## Dev log
Same as MVP: one line per ticket state change in `docs/logs/DEVLOG.md`; 5–10 line entry per finished ticket in `docs/HANDOFF.md` under a heading `## Web W<n>.<m> ...`. No git commits (ORC commits).
