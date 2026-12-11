"""FastAPI app: read-only chat API over the trained model.

Security choices (OWASP LLM Top 10 talking points):
  * no endpoint uploads data or retrains (training is CLI-only, LLM04)
  * input is length-capped and validated by Pydantic (LLM01, LLM10)
  * the model file is hash-checked before joblib (pickle) loads it (LLM03)
  * no docs, no debug, no stack traces or user messages in logs/responses (LLM02, LLM07)
"""

import asyncio
import hashlib
import hmac
import json
import logging
import os
import random
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from functools import lru_cache
from pathlib import Path

import joblib
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator
from starlette.exceptions import HTTPException as StarletteHTTPException

from app import admin
from app.bot import Bot
from app.text import scrub_pii
from app.trust import kb_entry, strip_html
from app.index import HybridIndex, IndexIntegrityError

MODEL_DIR = Path(os.environ.get("MODEL_DIR", Path(__file__).resolve().parent.parent / "models"))
MAX_MESSAGE = 500

log = logging.getLogger("chatbot")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
state: dict = {}


class ModelIntegrityError(RuntimeError):
    pass


def load_model() -> dict:
    """Verify hashes BEFORE loading anything (a tampered file must never be parsed).

    qa / docs: the pickle-free index (manifest.json of SHA256s; see app/index.py).
    classify:  model.joblib, whose SHA256 is checked first: joblib.load on a tampered
               file would be code execution.
    MODEL_SHA256 (set by deploy.sh) pins the hash a second time, outside the models folder,
    so an attacker who can write the models folder would also need to change the container.
    """
    pinned = os.environ.get("MODEL_SHA256", "").strip() or None
    metrics_path = MODEL_DIR / "metrics.json"
    metrics = json.loads(metrics_path.read_text()) if metrics_path.exists() else {}
    if (MODEL_DIR / "manifest.json").exists():
        try:
            index, meta = HybridIndex.load(MODEL_DIR, pinned)
        except IndexIntegrityError as e:
            raise ModelIntegrityError(str(e)) from e
        if index.fallback_reason:
            log.warning("semantic search unavailable, using lexical only: %s", index.fallback_reason)
        clf_path = MODEL_DIR / "classifier.joblib"
        classifier = joblib.load(clf_path) if clf_path.exists() else None  # hash checked in the manifest
        digest = (MODEL_DIR / "index.sha256").read_text().split()[0]
        return {"bot": Bot(meta, index, classifier), "bundle": meta, "metrics": metrics, "sha256": digest, "index": index}
    path = MODEL_DIR / "model.joblib"
    data = path.read_bytes()
    actual = hashlib.sha256(data).hexdigest()
    expected = (MODEL_DIR / "model.sha256").read_text().split()[0]
    for want in filter(None, (expected, pinned)):
        if not hmac.compare_digest(actual, want):
            raise ModelIntegrityError("model hash mismatch: refusing to load")
    bundle = joblib.load(path)
    return {"bot": Bot(bundle, None, bundle.get("classifier")), "bundle": bundle, "metrics": metrics, "sha256": actual, "index": None}


@asynccontextmanager
async def lifespan(_: FastAPI):
    state.update(load_model())  # fail fast at startup if the model is missing or tampered
    if state["bundle"].get("mode") == "kb" and (rows := admin.load_overlay()):
        apply_overlay(rows)  # admin edits survive restarts
    cached_reply.cache_clear()
    yield


# Same question -> same answer (the model is deterministic and never changes while running),
# so a repeated question is answered from memory instead of being recomputed (OWASP LLM10).
# Bounded: at most 2048 entries (< 10 MB), least recently used dropped first. In memory
# only, never on disk, and emptied on every deploy because the container is recreated.
@lru_cache(maxsize=2048)
def cached_reply(message: str) -> dict:
    return state["bot"].reply(message)


def apply_overlay(rows: list[dict]) -> dict:
    """Admin edits (by id) on top of the verified index entries, then rebuild the index in
    memory with the already-loaded embedding model, and swap it in."""
    base = state.get("base_entries") or state["bundle"]["entries"]
    state["base_entries"] = base
    by_id = {e["pid"]: e for e in base}
    for r in rows:
        entry, _ = kb_entry(r["id"], r["title"], r["text"], r["source_url"], r["last_updated"], r["language"])
        if entry:
            by_id[entry["pid"]] = entry
    entries = list(by_id.values())
    old = state["index"]
    index = HybridIndex(old.cfg).build([e["key"] for e in entries], None, embedder=old.embedder)
    bundle = {**state["bundle"], "entries": entries}
    state.update(bundle=bundle, index=index, bot=Bot(bundle, index, state["bot"].classifier))
    cached_reply.cache_clear()
    flags = {k: by_id[rows[-1]["id"]].get(k) for k in ("unsafe", "region", "outdated", "official")} if rows and rows[-1]["id"] in by_id else {}
    return {"entries": len(entries), "flags": flags}


admin._rebuild = apply_overlay

app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None, debug=False)
app.include_router(admin.router)


class ChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # unknown fields are rejected, not ignored
    message: str = Field(min_length=1, max_length=MAX_MESSAGE)

    @field_validator("message")
    @classmethod
    def not_blank(cls, v: str) -> str:
        v = strip_html(v)  # <script>, <b> and any other tag removed before anything else sees it
        if not v:
            raise ValueError("empty")
        return v


# ALL model work runs on ONE thread. FastAPI would otherwise run up to 40 requests in parallel
# threads, and each thread that calls torch starts its own OpenMP thread team: under a burst of
# 60 requests that exceeded the container's process limit and crashed the API (found by load
# test). One worker = one OMP team; a reply takes ~20-150 ms, and nginx caps each IP at 15 r/s.
MODEL_THREAD = ThreadPoolExecutor(max_workers=1, thread_name_prefix="model")


@app.post("/api/chat")
async def chat(body: ChatIn) -> dict:
    reply = await asyncio.get_running_loop().run_in_executor(MODEL_THREAD, cached_reply, body.message)
    # Logged for abuse monitoring, but CNIC / phone / email are MASKED first (LLM02).
    log.info("chat q=%r kind=%s source=%s", scrub_pii(body.message)[0][:120], reply.get("kind"),
             (reply.get("source") or {}).get("pid"))
    return reply


@app.get("/api/metrics")
def metrics() -> dict:
    return state["metrics"]


@app.get("/api/suggestions")
def suggestions() -> dict:
    pool = state["bundle"].get("suggestions", [])
    return {"suggestions": random.sample(pool, min(6, len(pool)))}


@app.get("/api/health")
def health() -> dict:
    b, index = state["bundle"], state.get("index")
    return {
        "status": "ok",
        "mode": b["mode"],
        "entries": len(b["entries"]),
        "retriever": index.active_mode if index else None,
        "embedding_model": index.embedder.name if index and index.embedder else None,
        "trained_at": b.get("trained_at"),
        "model_sha256": state["sha256"][:16],
    }


# ---- generic errors: never send stack traces or internals to the client ----
@app.exception_handler(RequestValidationError)
async def bad_request(_: Request, __: RequestValidationError) -> JSONResponse:
    return JSONResponse({"error": f"Send JSON like {{\"message\": \"...\"}} with 1 to {MAX_MESSAGE} characters."}, 422)


@app.exception_handler(StarletteHTTPException)
async def http_error(_: Request, exc: StarletteHTTPException) -> JSONResponse:
    return JSONResponse({"error": "Not found" if exc.status_code == 404 else "Request failed"}, exc.status_code)


@app.exception_handler(Exception)
async def server_error(_: Request, exc: Exception) -> JSONResponse:
    log.error("unhandled error: %s", type(exc).__name__)  # type only, no message content
    return JSONResponse({"error": "Something went wrong"}, 500)
