"""Hybrid search index: lexical (TF-IDF + BM25) fused with semantic (sentence embeddings).

    lexical  : the from-scratch Retriever (word + char TF-IDF, spelling fixes, optional BM25)
    semantic : cosine similarity between the query embedding and each entry's embedding
    hybrid   : weighted  score = (1 - alpha) * lexical + alpha * semantic
               or rrf    rank by sum of 1 / (60 + rank) over both lists (Reciprocal Rank Fusion);
                         the weighted score is still what the threshold is compared with.

Docs mode embeds every SENTENCE too, and a passage's semantic score is its best-matching
sentence: one 200-word passage often covers several topics, and a single passage vector
blurs them (measured: fragments R@1 78% -> 94% on a 125-passage PDF; Urdu questions matched
much better). The best sentence is also shown highlighted in the answer.

Why both: semantic search matches MEANING ("cost of a room" ~ "hostel charges") and Urdu
script; lexical search matches exact names, numbers, codes and Roman Urdu spellings, which
the embedding models handle badly. If the embedding model cannot load, the index falls back
to lexical only and keeps working.

Saved WITHOUT pickle: JSON + .npy/.npz files plus a manifest of SHA256 hashes, checked
before anything is loaded (joblib/pickle can run code when loaded; these formats cannot).
"""

import hashlib
import json
from pathlib import Path

import numpy as np
from rank_bm25 import BM25Okapi
from scipy import sparse

from app.engine import Retriever, char_vectorizer, word_vectorizer
from app.semantic import Embedder, try_load
from app.spelling import Speller
from app.text import normalize, split_sentences

MODES = ("lexical", "semantic", "hybrid")
FUSIONS = ("weighted", "rrf")
RRF_K = 60  # the usual constant: dampens the difference between rank 1 and rank 2
FORMAT = 2


class IndexIntegrityError(RuntimeError):
    pass


class HybridIndex:
    def __init__(self, cfg: dict):
        self.cfg = dict(cfg)  # kept so the admin page can rebuild the index in place
        self.mode = cfg["retriever"]
        self.fusion = cfg["fusion"]
        self.alpha = float(cfg["alpha"])
        self.answer_weight = float(cfg["answer_weight"])
        self.model_name = cfg["embedding_model"] if self.mode != "lexical" else None
        self.lexical: Retriever = Retriever.from_config(cfg)
        self.embedder: Embedder | None = None
        self.fallback_reason: str | None = None
        self.emb_key: np.ndarray | None = None
        self.emb_answer: np.ndarray | None = None
        self.sentence_level = cfg.get("mode") in ("docs", "kb")
        self.sentences: list[str] = []
        self.sent_owner: np.ndarray | None = None  # passage id of every sentence
        self.emb_sent: np.ndarray | None = None

    # ---------------------------------------------------------------- build
    def build(self, keys: list[str], answers: list[str] | None = None, embedder: Embedder | None = None) -> "HybridIndex":
        self.lexical.fit(keys, answers)
        self._keys_norm = [normalize(k) for k in keys]
        if self.model_name:
            self.embedder, self.fallback_reason = (embedder, None) if embedder else try_load(self.model_name)
        if self.embedder is not None:
            self.emb_key = self.embedder.encode(keys)
            if answers is not None and self.answer_weight > 0:
                self.emb_answer = self.embedder.encode(answers)
            if self.sentence_level:
                owner = []
                for i, k in enumerate(keys):
                    for sentence in split_sentences(k) or [k]:
                        self.sentences.append(sentence)
                        owner.append(i)
                self.sent_owner = np.array(owner, dtype=np.int32)
                self.emb_sent = self.embedder.encode(self.sentences)
        return self

    @property
    def active_mode(self) -> str:
        """What is really used: a semantic/hybrid config without a model runs lexically."""
        return self.mode if self.embedder is not None else "lexical"

    # ---------------------------------------------------------------- scoring
    def lexical_scores(self, query: str) -> np.ndarray:
        return self.lexical.scores(query)

    def semantic_text(self, query: str) -> str:
        """What the embedding model sees: the query with the speller's fixes applied.
        "grd kiasy calkulate" means nothing to it; "grade kaise calculated" does."""
        word_text, _, fixes = self.lexical.prepare(query)
        return word_text if fixes or word_text != normalize(query) else query

    def semantic_scores(self, query: str | None = None, q_vec: np.ndarray | None = None) -> np.ndarray | None:
        if self.embedder is None or self.emb_key is None:
            return None
        if q_vec is None:
            q_vec = self.embedder.encode([self.semantic_text(query or "")])[0]
        score = self.emb_key @ q_vec  # unit vectors: dot product = cosine similarity
        if self.emb_answer is not None:
            score = (1 - self.answer_weight) * score + self.answer_weight * (self.emb_answer @ q_vec)
        if self.emb_sent is not None:  # docs: a passage scores as well as its best sentence
            best = np.full(len(score), -1.0, dtype=np.float32)
            np.maximum.at(best, self.sent_owner, self.emb_sent @ q_vec)
            score = np.maximum(score, best)
        return np.clip(score, 0.0, 1.0)  # negative cosine = unrelated; keep scores in 0..1

    def best_sentence(self, query: str, idx: int) -> str | None:
        """The sentence of passage `idx` closest in meaning to the query (shown highlighted)."""
        if self.emb_sent is None or self.embedder is None:
            return None
        mine = np.flatnonzero(self.sent_owner == idx)
        if len(mine) == 0:
            return None
        q_vec = self.embedder.encode([self.semantic_text(query)])[0]
        return self.sentences[int(mine[np.argmax(self.emb_sent[mine] @ q_vec)])]

    def fuse(self, lex: np.ndarray, sem: np.ndarray | None, mode: str | None = None,
             fusion: str | None = None, alpha: float | None = None) -> tuple[np.ndarray, np.ndarray]:
        """Returns (ranking scores, absolute 0..1 scores used for the threshold)."""
        mode = mode or self.active_mode
        fusion = fusion or self.fusion
        alpha = self.alpha if alpha is None else alpha
        if sem is None or mode == "lexical":
            return lex, lex
        if mode == "semantic":
            return sem, sem
        weighted = (1 - alpha) * lex + alpha * sem
        if fusion == "rrf":
            rank_lex = np.empty_like(lex); rank_lex[np.argsort(-lex)] = np.arange(1, len(lex) + 1)
            rank_sem = np.empty_like(sem); rank_sem[np.argsort(-sem)] = np.arange(1, len(sem) + 1)
            return 1 / (RRF_K + rank_lex) + 1 / (RRF_K + rank_sem), weighted
        return weighted, weighted

    def scores(self, query: str) -> tuple[np.ndarray, np.ndarray]:
        return self.fuse(self.lexical_scores(query), self.semantic_scores(query))

    def prepare(self, query: str):
        return self.lexical.prepare(query)

    def explain(self, query: str, idx: int) -> list[dict]:
        return self.lexical.explain(query, idx)

    def highlight_terms(self, query: str, text: str) -> list[str]:
        """Query words (and their spelling fixes) that appear in the passage, for <mark>."""
        word_q, _, fixes = self.lexical.prepare(query)
        words = set(word_q.split()) | set(normalize(query).split()) | set(fixes.values())
        present = set(normalize(text).split())
        hits = {w for w in words if len(w) >= 3 and (w in present or any(p.startswith(w) for p in present if len(w) >= 4))}
        return sorted(hits, key=len, reverse=True)

    # ---------------------------------------------------------------- persistence
    def save(self, out: Path, extra: dict, extra_files: dict[str, Path] | None = None) -> str:
        """Write the index; returns the SHA256 of the manifest (pinned by deploy.sh).
        `extra_files` (e.g. the intent classifier) are hashed into the same manifest."""
        out.mkdir(parents=True, exist_ok=True)
        lex = self.lexical
        files: dict[str, Path] = dict(extra_files or {})

        def npz(name: str, m) -> None:
            if m is not None:
                files[name] = out / name
                sparse.save_npz(files[name], m.tocsr())

        npz("word.npz", lex.word_matrix)
        npz("char.npz", lex.char_matrix)
        npz("answer_word.npz", lex.answer_word)
        npz("answer_char.npz", lex.answer_char)
        for name, arr in (("emb_key.npy", self.emb_key), ("emb_answer.npy", self.emb_answer),
                          ("emb_sent.npy", self.emb_sent), ("sent_owner.npy", self.sent_owner)):
            if arr is not None:
                files[name] = out / name
                np.save(files[name], arr, allow_pickle=False)

        meta = {
            "format": FORMAT,
            **extra,
            "retriever": {"mode": self.mode, "active_mode": self.active_mode, "fusion": self.fusion,
                          "alpha": self.alpha, "answer_weight": self.answer_weight,
                          "fallback_reason": self.fallback_reason},
            "embedding": None if self.embedder is None else
                {"model": self.embedder.name, "revision": self.embedder.revision, "sha256": self.embedder.sha256},
            "lexical": {
                "params": {"w_word": lex.w_word, "w_char": lex.w_char, "w_bm25": lex.w_bm25, "w_answer": lex.w_answer,
                           "spell": lex.spell, "stopwords": lex.stopwords},
                "word_vocab": {k: int(v) for k, v in lex.word_vec.vocabulary_.items()},
                "word_idf": lex.word_vec.idf_.tolist(),
                "char_vocab": {k: int(v) for k, v in lex.char_vec.vocabulary_.items()},
                "char_idf": lex.char_vec.idf_.tolist(),
                "speller_counts": lex.speller.vocab,
                "keys_norm": self._keys_norm,
            },
            "sentences": self.sentences,
        }
        files["index.json"] = out / "index.json"
        files["index.json"].write_text(json.dumps(meta, ensure_ascii=False))
        manifest = {name: _sha256(path) for name, path in sorted(files.items())}
        (out / "manifest.json").write_text(json.dumps(manifest, indent=2))
        digest = _sha256(out / "manifest.json")
        (out / "index.sha256").write_text(f"{digest}  manifest.json\n")
        for stale in ("model.joblib", "model.sha256"):  # an old pickle bundle must not linger
            (out / stale).unlink(missing_ok=True)
        return digest

    @classmethod
    def load(cls, path: Path, pinned: str | None = None) -> tuple["HybridIndex", dict]:
        """Verify every hash first, then load. Raises IndexIntegrityError on any mismatch."""
        manifest_file = path / "manifest.json"
        digest = _sha256(manifest_file)
        expected = (path / "index.sha256").read_text().split()[0]
        for want in filter(None, (expected, pinned)):
            if digest != want:
                raise IndexIntegrityError("index manifest hash mismatch: refusing to load")
        manifest = json.loads(manifest_file.read_text())
        for name, want in manifest.items():
            if _sha256(path / name) != want:
                raise IndexIntegrityError(f"{name} hash mismatch: refusing to load")
        meta = json.loads((path / "index.json").read_text())
        r, lx = meta["retriever"], meta["lexical"]
        cfg = {"mode": meta.get("mode"), "retriever": r["mode"], "fusion": r["fusion"], "alpha": r["alpha"], "answer_weight": r["answer_weight"],
               "embedding_model": (meta["embedding"] or {}).get("model"),
               "word_weight": lx["params"]["w_word"], "char_weight": lx["params"]["w_char"],
               "bm25_weight": lx["params"]["w_bm25"], "spell_correct": lx["params"]["spell"],
               "stopwords": lx["params"]["stopwords"]}
        idx = cls(cfg)
        lex = idx.lexical
        lex.word_vec = word_vectorizer(stopwords=lex.stopwords)
        lex.word_vec.vocabulary_, lex.word_vec.idf_ = lx["word_vocab"], np.array(lx["word_idf"])
        lex.char_vec = char_vectorizer()
        lex.char_vec.vocabulary_, lex.char_vec.idf_ = lx["char_vocab"], np.array(lx["char_idf"])
        load = lambda n: sparse.load_npz(path / n) if n in manifest else None  # noqa: E731
        lex.word_matrix, lex.char_matrix = load("word.npz"), load("char.npz")
        lex.answer_word, lex.answer_char = load("answer_word.npz"), load("answer_char.npz")
        lex.speller = Speller().from_counts(lx["speller_counts"])
        idx._keys_norm = lx["keys_norm"]
        lex.bm25 = BM25Okapi([t.split() or [""] for t in idx._keys_norm]) if lex.w_bm25 > 0 else None
        if meta["embedding"]:
            idx.embedder, idx.fallback_reason = try_load(meta["embedding"]["model"])
            if idx.embedder is not None and idx.embedder.sha256 != meta["embedding"]["sha256"]:
                idx.embedder, idx.fallback_reason = None, "embedding model differs from the one used to build the index"
            if idx.embedder is not None:
                idx.emb_key = np.load(path / "emb_key.npy", allow_pickle=False)
                if "emb_answer.npy" in manifest:
                    idx.emb_answer = np.load(path / "emb_answer.npy", allow_pickle=False)
                if "emb_sent.npy" in manifest:
                    idx.emb_sent = np.load(path / "emb_sent.npy", allow_pickle=False)
                    idx.sent_owner = np.load(path / "sent_owner.npy", allow_pickle=False)
                    idx.sentences = meta["sentences"]
        return idx, meta


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()
