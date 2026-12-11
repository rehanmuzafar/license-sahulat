"""Admin page API (AIrHack Level 3): add or edit knowledge-base rows, then re-index in place.

Security:
  * password comes from ADMIN_PASSWORD, a server-side secret file (never in git, never in code);
    disabled entirely if it is missing or shorter than 12 characters
  * compared in constant time (hmac.compare_digest); 5 wrong tries per IP -> locked 10 minutes
  * rows are validated (lengths, id pattern) and go through the SAME trust rules as the CSV:
    an injected or scam row is quarantined, never answered
  * edits are stored as JSON (no pickle) in /admin-data, the only writable folder
"""

import hmac
import json
import os
import re
import threading
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

ADMIN_DIR = Path(os.environ.get("ADMIN_DIR", "/admin-data"))
OVERLAY = ADMIN_DIR / "rows.json"
MAX_FAILS, LOCK_SECONDS = 5, 600

router = APIRouter(prefix="/api/admin")
_fails: dict[str, list[float]] = {}
_lock = threading.Lock()
_rebuild = None  # set by main: callable(rows) -> dict


class Row(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(min_length=1, max_length=20, pattern=r"^[A-Za-z0-9_-]+$")
    title: str = Field(default="", max_length=200)
    text: str = Field(min_length=1, max_length=2000)
    source_url: str = Field(default="", max_length=300)
    last_updated: str = Field(default="", max_length=20)
    language: str = Field(default="en", max_length=20)


def password() -> str | None:
    pw = os.environ.get("ADMIN_PASSWORD", "")
    return pw if len(pw) >= 12 else None


def client_ip(request: Request) -> str:
    return request.headers.get("x-real-ip") or (request.client.host if request.client else "?")


def check(request: Request) -> None:
    pw = password()
    if pw is None:
        raise HTTPException(404)
    ip, now = client_ip(request), time.time()
    recent = [t for t in _fails.get(ip, []) if now - t < LOCK_SECONDS]
    _fails[ip] = recent
    if len(recent) >= MAX_FAILS:
        raise HTTPException(429)
    given = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(given.encode(), pw.encode()):
        recent.append(now)
        raise HTTPException(401)
    _fails.pop(ip, None)


def load_overlay() -> list[dict]:
    try:
        rows = json.loads(OVERLAY.read_text(encoding="utf-8"))
        return [Row(**r).model_dump() for r in rows]  # re-validated on every load
    except (FileNotFoundError, ValueError, TypeError):
        return []


def save_overlay(rows: list[dict]) -> None:
    ADMIN_DIR.mkdir(parents=True, exist_ok=True)
    tmp = OVERLAY.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(OVERLAY)  # atomic: a crash never leaves half a file


@router.get("/rows")
def rows(request: Request) -> dict:
    check(request)
    from app.main import state  # noqa: PLC0415 (avoid an import cycle)
    edited = {r["id"] for r in load_overlay()}
    keep = ("pid", "title", "answer", "url", "date", "lang", "unsafe", "region", "outdated", "official")
    return {"rows": [{k: e.get(k) for k in keep} | {"edited": e.get("pid") in edited} for e in state["bundle"]["entries"]]}


@router.post("/rows")
def upsert(row: Row, request: Request) -> dict:
    check(request)
    with _lock:  # one rebuild at a time
        overlay = [r for r in load_overlay() if r["id"] != row.id] + [row.model_dump()]
        started = time.perf_counter()
        from app.main import MODEL_THREAD  # noqa: PLC0415 - same single model thread as chat
        info = MODEL_THREAD.submit(_rebuild, overlay).result()
        save_overlay(overlay)
    return {"ok": True, "seconds": round(time.perf_counter() - started, 1), **info}
