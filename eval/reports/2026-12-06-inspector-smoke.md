# Eval inspector 2026-12-06

Mode: LLM_MODE=replay, adapter: real agents (apps/worker/src/agents), SMOKE (template rows, synthetic testsrc2 media)
LLM calls: 6, cost $0.0000, sources: {"synthetic":6}

> **NOT A QUALITY MEASUREMENT.** Replay/synthetic outputs only prove the harness runs against real agent code. Real numbers need LLM_MODE=live + ANTHROPIC_API_KEY (+ Mo's labels for Scout/Inspector).

- Labelled rows: 40 (TODO template rows skipped: 0); missing media in eval/media/: 0; scored: 6
- Keep/reject accuracy: 100% (6/6)
- Category accuracy (keeps): 100% (6/6)

| code | support | precision | recall |
|---|---|---|---|
| dark | 0 | n/a | n/a |
| grading | 0 | n/a | n/a |
| text | 0 | n/a | n/a |
| logo | 0 | n/a | n/a |
| split | 0 | n/a | n/a |
| static | 0 | n/a | n/a |
| faces | 0 | n/a | n/a |
| swimwear | 0 | n/a | n/a |
| landscape | 0 | n/a | n/a |
| low_quality | 0 | n/a | n/a |
| ad | 0 | n/a | n/a |
| generic | 0 | n/a | n/a |
| party | 0 | n/a | n/a |
| transition | 0 | n/a | n/a |
| wrong_hotel | 0 | n/a | n/a |
