# Same Python as the laptop that builds the index.
FROM python:3.14.10-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 \
    # Embedding models: read-only mount, never fetched at runtime.
    HF_MODELS_DIR=/hf_models HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    HF_HOME=/tmp/hf OMP_NUM_THREADS=2 TOKENIZERS_PARALLELISM=false

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-compile -r requirements.txt \
 && useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin app

# Code + the model pin file. The index and the model weights are mounted read-only at runtime.
COPY app/ app/
COPY models.lock.json .

# The only writable place: admin edits (rows.json). A named volume copies this ownership.
RUN mkdir -p /admin-data && chown app /admin-data
USER app
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=60s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=2).status != 200)"
# One worker: the embedding model costs ~1 GB of RAM per process; a query takes ~15 ms.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", \
     "--no-server-header", "--no-access-log", "--timeout-keep-alive", "5", "--limit-concurrency", "64"]
