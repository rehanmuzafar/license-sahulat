"""Pretrained sentence-embedding model, used ONLY to search the dataset (no generation).

A sentence-transformer turns a text into a 384-number vector so that texts with a similar
MEANING get nearby vectors, even with no words in common ("hostel charges" ~ "cost of a
room"). The multilingual model also maps Urdu script and English into the same space.

Safety (OWASP LLM03, supply chain):
  * loaded only from backend/hf_models/ with local_files_only=True: no network at runtime
  * weights are safetensors (plain tensors, cannot run code, unlike pickle .bin files)
  * the weights' SHA256 must match backend/models.lock.json, pinned at download time
  * trust_remote_code is never enabled
"""

import hashlib
import json
import os
from pathlib import Path

import numpy as np

BACKEND = Path(__file__).resolve().parent.parent
HF_DIR = Path(os.environ.get("HF_MODELS_DIR", BACKEND / "hf_models"))
LOCK = Path(os.environ.get("HF_MODELS_LOCK", BACKEND / "models.lock.json"))

os.environ.setdefault("HF_HUB_OFFLINE", "1")  # never reach out to the Hub at runtime
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")


class EmbeddingError(RuntimeError):
    pass


def model_dir(name: str) -> Path:
    return HF_DIR / name.replace("/", "__")


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


class Embedder:
    def __init__(self, name: str):
        lock = json.loads(LOCK.read_text()) if LOCK.exists() else {}
        if name not in lock:
            raise EmbeddingError(f"{name} is not pinned in {LOCK.name} (run: make models)")
        path = model_dir(name)
        weights = path / "model.safetensors"
        if not weights.exists():
            raise EmbeddingError(f"{name} is not downloaded (run: make models)")
        if _sha256(weights) != lock[name]["safetensors_sha256"]:
            raise EmbeddingError(f"{name}: weights do not match the pinned hash, refusing to load")
        try:
            import torch
            from sentence_transformers import SentenceTransformer

            torch.set_num_threads(max(1, min(4, os.cpu_count() or 1)))
            self.model = SentenceTransformer(str(path), device="cpu", local_files_only=True, trust_remote_code=False)
        except Exception as e:  # missing torch, corrupt files...: the caller falls back to lexical
            raise EmbeddingError(f"{name} failed to load: {type(e).__name__}") from e
        self.name = name
        self.revision = lock[name]["revision"]
        self.sha256 = lock[name]["safetensors_sha256"]

    def encode(self, texts: list[str], batch_size: int = 32) -> np.ndarray:
        """Unit-length float32 vectors, so a dot product is the cosine similarity."""
        vectors = self.model.encode(texts, batch_size=batch_size, normalize_embeddings=True,
                                    convert_to_numpy=True, show_progress_bar=False)
        return vectors.astype(np.float32)


def try_load(name: str | None) -> tuple["Embedder | None", str | None]:
    """(embedder, None) or (None, reason). Never raises: the bot must still work lexically."""
    if not name:
        return None, "no embedding model configured"
    try:
        return Embedder(name), None
    except EmbeddingError as e:
        return None, str(e)
