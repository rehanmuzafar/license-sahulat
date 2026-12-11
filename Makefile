# One command per task. Run `make` to list them.
VENV := $(CURDIR)/.venv/bin
PY   := $(VENV)/python
PIP  := $(VENV)/pip

.DEFAULT_GOAL := help
.PHONY: help inspect setup models index train tune evalq test dev api web build preview deploy audit samples check clean

help:  ## list commands
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'

setup:  ## create the venv and install everything (laptop), then download the models
	python3 -m venv .venv
	$(PIP) install -q -r backend/requirements-train.txt
	cd frontend && npm ci --no-audit --no-fund
	$(MAKE) models

models:  ## download the pinned embedding models into backend/hf_models (~560 MB, once)
	$(PY) scripts/download_models.py

index:  ## chunk + embed + index dataset.yaml, evaluate, save (the 11:30 command)
	$(PY) backend/train.py

inspect:  ## first look at a new dataset + suggested dataset.yaml (FILE=data/x.csv)
	cd backend && $(PY) inspect_data.py $(abspath $(FILE))

train:  ## same as make index (old name)
	$(PY) backend/train.py

tune:  ## try lexical settings + alpha on held-out questions, print the best
	$(PY) backend/tune.py

evalq:  ## ask the finished bot every question in test_queries.csv: Recall@1/3/5, MRR, refusals
	cd backend && $(PY) eval_queries.py

test:  ## backend tests (API, security, preprocessing)
	cd backend && $(PY) -m pytest -q

api:  ## run the API locally on 127.0.0.1:8000
	cd backend && $(VENV)/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload

web:  ## run the frontend dev server on :5173 (proxies /api)
	cd frontend && npx vite --host 127.0.0.1 --port 5173

dev:  ## API + frontend together (Ctrl+C stops both)
	@trap 'kill 0' INT TERM; $(MAKE) -s api & $(MAKE) -s web & wait

build:  ## production build of the frontend (fails on innerHTML)
	cd frontend && npm run build

preview: build  ## serve the build with the production CSP on :4173
	cd frontend && npx vite preview --host 127.0.0.1 --port 4173

check: test build  ## everything that must pass before deploying

deploy: check  ## test, build, ship to the VPS, health check
	SKIP_BUILD=1 ./deploy.sh

audit:  ## dependency vulnerability scan (OWASP LLM03)
	$(PIP) install -q pip-audit
	$(VENV)/pip-audit -r backend/requirements.txt
	cd frontend && npm audit --omit=dev

samples:  ## regenerate the fake sample datasets
	$(PY) scripts/make_samples.py

clean:
	rm -rf frontend/dist backend/.pytest_cache
	find . -name __pycache__ -not -path './.venv/*' -prune -exec rm -rf {} +
