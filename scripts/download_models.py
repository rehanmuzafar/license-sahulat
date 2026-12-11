"""Download the embedding models into backend/hf_models/, pinned to an exact revision.

    python scripts/download_models.py          (make models)

First run: resolves each model's current commit and writes it to backend/models.lock.json
(commit that file). Later runs download exactly that commit, so every machine gets the same
weights (OWASP LLM03, supply chain). Only safetensors weights and config files are fetched,
never pickle (.bin) weights, and no custom code (trust_remote_code stays off).
The bot then loads them with local_files_only=True: no network needed at runtime.
"""

import hashlib
import json
from pathlib import Path

from huggingface_hub import HfApi, snapshot_download

ROOT = Path(__file__).resolve().parent.parent
DEST = ROOT / "backend" / "hf_models"
LOCK = ROOT / "backend" / "models.lock.json"
MODELS = [
    "sentence-transformers/all-MiniLM-L6-v2",
    "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
]
ALLOW = ["*.json", "*.txt", "model.safetensors", "sentencepiece.bpe.model", "1_Pooling/*"]


def local_dir(repo: str) -> Path:
    return DEST / repo.replace("/", "__")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def main() -> None:
    lock = json.loads(LOCK.read_text()) if LOCK.exists() else {}
    for repo in MODELS:
        revision = lock.get(repo, {}).get("revision") or HfApi().model_info(repo).sha
        path = snapshot_download(repo, revision=revision, local_dir=local_dir(repo), allow_patterns=ALLOW)
        weights = Path(path) / "model.safetensors"
        digest = sha256(weights)
        expected = lock.get(repo, {}).get("safetensors_sha256")
        if expected and expected != digest:
            raise SystemExit(f"{repo}: weights hash {digest} does not match the lock file {expected}")
        lock[repo] = {"revision": revision, "safetensors_sha256": digest}
        size = sum(f.stat().st_size for f in Path(path).rglob("*") if f.is_file() and ".cache" not in f.parts)
        print(f"{repo} @ {revision[:12]}  {size / 1e6:.0f} MB  weights sha256 {digest[:16]}…")
    LOCK.write_text(json.dumps(lock, indent=2) + "\n")
    print(f"pinned in {LOCK.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
