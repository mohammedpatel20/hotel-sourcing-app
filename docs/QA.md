# QA strategy

| Layer | Tool / location | Env modes | Run |
|---|---|---|---|
| Unit | Vitest project `unit`: `packages/**/test`, `apps/worker/test`, `apps/ig-runner/test`, `eval/**` | No network, no DB. LLM replay/fixtures only | `pnpm test` |
| Integration | Vitest project `integration`: `tests/integration/**` | Local Supabase running (`make up`), `IG_SOURCE=fixture`, `LLM_MODE=replay`. Uses real RPCs (job functions, `apply_qc_action`, `check_hotel_complete`). Never `supabase db reset` | `pnpm test:integration` |
| UI E2E | Playwright, `apps/web/e2e` (FE owns) | Web on :3100 + local Supabase, seeded admin | `pnpm --filter @hsa/web test:e2e` |
| Pipeline E2E | `tests/e2e-pipeline/full-chain.test.ts` | `IG_SOURCE=fixture`, `LLM_MODE=replay`, `EXPORT_TARGET=local`, local Supabase; no other worker running | `pnpm test:pipeline` |
| UI E2E (real) | `apps/web/e2e/real.spec.ts`, `real-pipeline.spec.ts` (@real) | docker web :3100 + Supabase; pipeline spec needs `make pipeline-demo` first (mutates that hotel) | `E2E_REAL=1 pnpm --filter @hsa/web exec playwright test` |
| Eval | `eval/run.ts` | `LLM_MODE=replay` (synthetic fallback, harness check) or `live` (real quality numbers, needs `ANTHROPIC_API_KEY`) | `pnpm exec tsx eval/run.ts --agent finder\|scout\|inspector [--limit N]` |

## Rules
- Tests never touch live Instagram or live Claude; only `eval` with `LLM_MODE=live` calls Claude, manually.
- Eval media (`eval/media/`) and reports are not committed with videos; labels are codes only.
- `eval/hotels.ground-truth.json` is written only by `eval/build-ground-truth.ts`.

## Run everything
```
make up                                  # Supabase + stack
pnpm test                                # unit
pnpm test:integration                    # needs Supabase
# API tests need: cd apps/web && set -a && . ../../.env && set +a && pnpm exec next dev -p 3190  (only dev server on apps/web/.next at a time)
pnpm test:pipeline                       # full chain, ~30 s
pnpm --filter @hsa/web exec playwright test   # UI mock project (own dev server on 3101; stop the 3190 server first)
make pipeline-demo && E2E_REAL=1 pnpm --filter @hsa/web exec playwright test   # UI real project vs docker web :3100
pnpm exec tsx eval/run.ts --agent finder|scout|inspector [--smoke]   # eval harness (real agent code)
```

## Eval targets
Reject recall >= 85% on text, logo, split, faces. Needs >= 10 labelled examples per type to be meaningful (see `eval/README.md`). `eval/lib/agents.ts` now calls the real worker agents. In replay (synthetic fallback) numbers are NOT quality measurements (banner in report); `--smoke` runs template rows on synthetic media. See `docs/reports/phase-3-qa.md`.
