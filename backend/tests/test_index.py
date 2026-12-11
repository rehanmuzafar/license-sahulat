"""Hybrid index: persistence without pickle, lexical fallback, docs sources."""

import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from app import semantic
from app.bot import Bot
from app.index import HybridIndex
from app.loader import load_config, load_entries

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture(scope="module")
def qa():
    cfg = load_config(ROOT / "data/samples/configs/qa.yaml")
    df, _ = load_entries(cfg, ROOT)
    return cfg, df


def test_saved_index_scores_exactly_like_the_built_one(qa, tmp_path):
    cfg, df = qa
    built = HybridIndex(cfg).build(df.key.tolist(), df.answer.tolist())
    built.save(tmp_path, {"mode": "qa", "threshold": 0.3, "entries": []})
    loaded, _ = HybridIndex.load(tmp_path)
    assert not list(tmp_path.glob("*.joblib")) and not list(tmp_path.glob("*.pkl"))
    for q in ("hostel ki fees kitni hai", "grd kiasy calkulate huta hyn", "When is the library open?"):
        for a, b in zip(built.scores(q), loaded.scores(q)):
            assert np.allclose(a, b, atol=1e-6)


def test_falls_back_to_lexical_without_the_embedding_model(qa, monkeypatch, tmp_path):
    cfg, df = qa
    monkeypatch.setattr(semantic, "LOCK", tmp_path / "missing.lock.json")
    index = HybridIndex(cfg).build(df.key.tolist(), df.answer.tolist())
    assert index.active_mode == "lexical" and "not pinned" in index.fallback_reason
    ranking, scores = index.scores("what are the library timings")
    assert "library" in df.key[int(np.argmax(ranking))].lower()


def test_docs_answer_is_a_verbatim_passage_with_source(tmp_path):
    out = tmp_path / "docs"
    subprocess.run([sys.executable, str(ROOT / "backend/train.py"), "--config", str(ROOT / "data/samples/configs/docs.yaml"),
                    "--out", str(out)], check=True, capture_output=True)
    index, meta = HybridIndex.load(out)
    bot = Bot(meta, index)
    r = bot.reply("Can I bring food into the library?")
    assert r["kind"] == "dataset" and r["answer"] in [e["key"] for e in meta["entries"]]
    assert "Library" in r["source"]["section"] and r["source"]["file"].endswith("docs_handbook.md")
    assert "food" in r["highlights"] and "library" in r["highlights"]
    off = bot.reply("who won the cricket world cup")
    assert off["fallback"] and off["answer"].startswith("Not found in the provided data")
