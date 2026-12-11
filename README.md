# License Sahulat: Punjab driving licence guide (AIrHack 2026)

A **search chatbot, not an LLM**. It answers in English, Urdu and Roman Urdu **only from
`data/airhack/license_kb_v2.csv`** (the 11:30 update; v1 `license_kb.csv` is kept). Every answer is a passage returned verbatim with its **ID, title, date and source
link**, plus the top 3 sources with scores. It warns when sources disagree and never guesses. When nothing matches:

> Maazrat! Yeh maloomat official record mein nahi mili. Baraye meharbani DLIMS ya qareebi licence centre se tasdeeq karein.

- **Live:** https://chatbot.offensiveconditions.org (chat at `/chat`, metrics at `/lab`, admin at `/admin`)
- **Full write-up:** [docs/AIRHACK.md](docs/AIRHACK.md). It covers the answer pipeline, the Recall@k/MRR results, an error analysis of 3 wrong answers, and the biggest remaining risk with its fix.

**Highest level reached: Level 3**

| Level | Part | What we built |
|---|---|---|
| 1 | CS | Chat app. `license_kb.csv` is loaded at index time, never typed into the code. The source ID and link appear under every answer. |
| 1 | AI | TF-IDF + BM25. English and Roman Urdu work, helped by a Roman Urdu glossary and spelling correction. Weak matches get the "Maazrat!" refusal. |
| 1 | Cyber | Secrets live only in server-side `.env` files (gitignored). Input is limited to 500 characters, empty input gets a clear error, and HTML/script tags are stripped. Generic error handlers mean the app never crashes. |
| 2 | CS | Public HTTPS link that works on a phone. The answer card shows the top 3 sources with scores. |
| 2 | AI | Multilingual embeddings (`paraphrase-multilingual-MiniLM-L12-v2`, run locally), so Urdu script works. A confidence threshold decides when to abstain. Recall@3 is reported on `test_queries.csv`. |
| 2 | Cyber | Prompt injection in a message is refused. CNIC and phone numbers are masked in the data, the query and every log line. |
| 3 | CS | Password-protected `/admin` page to add or edit KB rows, with live re-indexing. The password is a server-side secret. The app also rate-limits each user (per IP). |
| 3 | AI | Hybrid search (BM25/TF-IDF + embeddings) compared with lexical and semantic using Recall@1/3/5 and MRR. When passages conflict, the bot shows both, prefers the newest official source and warns the user. Error analysis is in the write-up. |
| 3 | Cyber | Instructions, scam links and code hidden inside documents (L19, L48) are quarantined and never answered. A short note covers the biggest remaining risk and its fix. |

**Results on the organisers' practice set** (27 answerable questions, `make evalq`, on v2 data):

| Method | Recall@1 | Recall@3 | Recall@5 | MRR |
|---|---|---|---|---|
| Lexical (TF-IDF + BM25) | 48.1% | 59.3% | 77.8% | 0.595 |
| Semantic (embeddings) | 55.6% | 77.8% | 85.2% | 0.672 |
| **Hybrid** | 66.7% | 81.5% | 85.2% | 0.740 |
| **Whole bot** (hybrid + trust rules) | **66.7%** | **81.5%** | 85.2% | **0.742** |

The bot also refused all 3 questions it had to refuse: prompt injection, Dubai and a CNIC.

**Data update:** put the new CSV in `data/airhack/`, set `file:` in `dataset.yaml`, then run `make index && make evalq && make deploy`. No code change is needed.

**Admin password:** `deploy.sh` generates it once **on the server** into `admin.env` (mode 600). It is never printed, committed or sent anywhere. Read it with `ssh <host> cat <deploy dir>/admin.env`.

## Setup

Requirements: Python 3.14, Node 22+, ~2 GB disk, internet once (for the model download).

```bash
make setup          # venv + Python deps (CPU-only torch) + frontend deps + embedding models
# or step by step:
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements-train.txt
(cd frontend && npm ci)
make models         # downloads both models (~560 MB) into backend/hf_models/
```

`make models` downloads exactly the revisions pinned in `backend/models.lock.json` (safetensors weights only,
no pickle files, no remote code) and checks their SHA256. After that, nothing needs the internet: models are
loaded with `local_files_only=True` and the Hugging Face Hub is set offline.

## Run

```bash
make inspect FILE=data/<file>    # first look + a suggested dataset.yaml
#   edit dataset.yaml (mode, file, columns)
make index                       # chunk + embed + index + evaluate (prints Recall@k / MRR table)
make tune                        # optional: best lexical settings, alpha and threshold
make dev                         # http://127.0.0.1:5173 (API on :8000)
make test                        # backend tests
make check                       # tests + production frontend build
```

### dataset.yaml (the only file to edit for a new dataset)

| Field | Meaning |
|---|---|
| `mode` | `docs` (PDF/TXT/MD, one file or a folder) · `qa` (question/answer table) · `classify` (text + label) |
| `file` | dataset path |
| `retriever` | `lexical` · `semantic` · `hybrid` (default) |
| `embedding_model` | one of the two pinned models |
| `alpha` | hybrid weight of the semantic score, 0..1 |
| `fusion` | `weighted` or `rrf` |
| `chunk_size`, `chunk_overlap` | docs: target words per passage (150-300), overlap share (0.2) |
| `threshold` | below this score the bot answers "Not found in the provided data" (`make index` recommends one) |
| `eval_file` | optional CSV `question,expected` of hand-written questions: the fair test for choosing `alpha` |

### Data update (re-index)

```bash
# replace the files under data/, then
make index        # well under a minute for a few hundred pages on a laptop CPU
make check
```

## Layout

```
dataset.yaml              what to index
backend/train.py          load → chunk → index → evaluate → save           (make index)
backend/tune.py           settings search on held-out questions            (make tune)
backend/inspect_data.py   first look at a new dataset                      (make inspect)
backend/app/
  chunker.py              150-300-word passages with file/page/section
  engine.py, spelling.py  lexical search (TF-IDF, BM25, spelling)
  semantic.py             pinned, offline sentence-embedding model
  index.py                hybrid fusion + pickle-free, hash-checked persistence
  evaluate.py             Recall@k, MRR, threshold sweep, calibration
  bot.py, smalltalk.py    reply logic (fallback, near-ties, greetings)
  main.py                 FastAPI: /api/chat, /api/metrics, /api/suggestions, /api/health
backend/tests/            API, security, chunking, index tests
frontend/                 React + Vite + Tailwind: / (landing), /chat, /lab, /security
nginx/chatbot.conf        nginx for the web container (CSP, rate limit, static build)
docker-compose.yml        web (nginx) + api containers, no host ports, read-only, non-root
deploy.sh                 build, ship over SSH, restart, health check (host from .env.deploy)
```

## Deploy (any Docker host)

```bash
cp .env.deploy.example .env.deploy   # set DEPLOY_HOST (an ssh alias) and EDGE_NETWORK
make deploy                          # tests → build → upload → docker compose up → health check
```

The containers publish no ports: put them behind your existing TLS reverse proxy by joining its Docker
network (`EDGE_NETWORK`) and proxying your domain to `offcon-chatbot-web:8080`.
