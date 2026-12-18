.PHONY: up down reset logs verify ps status gate pipeline-demo backup
IGPID := logs/ig-runner.pid

up:
	supabase start
ifeq ($(RESET),1)
	./scripts/ops/safe-reset.sh
endif
	./scripts/dev/env-from-supabase.sh
	docker compose up -d --build web worker
	@mkdir -p logs
	@if [ -f $(IGPID) ] && kill -0 $$(cat $(IGPID)) 2>/dev/null; then echo "ig-runner already running"; else \
	  set -a; . ./.env; set +a; \
	  nohup pnpm --filter @hsa/ig-runner start >> logs/ig-runner.log 2>&1 & echo $$! > $(IGPID); echo "ig-runner started"; fi
	@echo "web: http://localhost:3100  studio: http://127.0.0.1:55323"

down:
	docker compose down
	@./scripts/ops/stop-ig-runner.sh
	supabase stop

reset:
	./scripts/ops/safe-reset.sh

logs:
	@mkdir -p logs; touch logs/ig-runner.log
	@tail -n 20 -f logs/ig-runner.log & docker compose logs -f; kill %1 2>/dev/null || true

verify:
	pnpm typecheck && pnpm lint && pnpm test

ps status:
	@docker compose ps
	@if [ -f $(IGPID) ] && kill -0 $$(cat $(IGPID)) 2>/dev/null; then echo "ig-runner: running (pid $$(cat $(IGPID)))"; else echo "ig-runner: stopped"; fi
	@supabase status 2>&1 | head -15

gate:
	./scripts/ops/gate.sh

# Offline pipeline demo (P3.1): worker + ig-runner natively on one fixture hotel until its clips are pending.
pipeline-demo:
	./scripts/dev/pipeline-demo.sh

# Dump of this project's local DB to ./backups/ (gitignored).
backup:
	./scripts/ops/backup.sh
