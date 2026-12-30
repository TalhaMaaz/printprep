UV ?= $(shell command -v uv || echo $(HOME)/.local/bin/uv)

.PHONY: setup dev run web test test-py test-web samples bench

setup:            ## install Python + web deps
	$(UV) sync
	cd web && npm ci --no-fund --no-audit

run:              ## production mode: built UI served by Python on :8765
	./run.sh

dev:              ## hot-reload: API on :8765 + Vite on :5173 (open :5173)
	@trap 'kill 0' INT TERM EXIT; \
	$(UV) run printprep serve --reload & \
	(cd web && npm run dev) & \
	wait

web:              ## build the web UI
	cd web && npm run build

test: test-py test-web

test-py:
	$(UV) run pytest

test-web:
	cd web && npx tsc -b && npx vitest run

samples:
	$(UV) run printprep samples samples

bench:            ## preview latency against a running server
	$(UV) run python scripts/bench_preview.py $(CURDIR)/samples/mixed.pdf
