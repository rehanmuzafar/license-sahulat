"""Reads dataset.yaml and turns the dataset file into clean entries. Training-time only."""

import difflib
import hashlib
import json
from pathlib import Path

import pandas as pd
import yaml

from app.chunker import DOC_SUFFIXES, chunk_paths
from app import trust
from app.text import find_pii, normalize, scrub_pii, split_sentences

MODES = ("qa", "docs", "classify", "kb")
DEFAULTS = {
    "mode": "qa",
    "file": None,
    "question_col": "question",
    "answer_col": "answer",
    "text_col": None,
    "label_col": None,
    "threshold": 0.3,
    "word_weight": 0.5,
    "char_weight": 0.5,
    "bm25_weight": 0.0,
    "answer_weight": 0.5,
    "spell_correct": True,
    "stopwords": False,
    "ambiguity_margin": 0.03,
    "scrub_answers": True,
    "chunk_size": 220,           # docs: target words per passage (150-300)
    "chunk_overlap": 0.2,        # docs: share of a passage repeated in the next one
    "retriever": "hybrid",       # lexical | semantic | hybrid
    "embedding_model": "sentence-transformers/all-MiniLM-L6-v2",
    "alpha": 0.5,                # hybrid: weight of the semantic score (0 = lexical only, 1 = semantic only)
    "fusion": "weighted",        # weighted | rrf
    "eval_file": None,           # optional CSV: question, expected (text that the right passage/answer contains)
    "smalltalk": True,
    # kb mode: a table of passages with their source (id, title, text, url, date, language)
    "id_col": "id",
    "title_col": "title",
    "url_col": "source_url",
    "date_col": "last_updated",
    "lang_col": "language",
    "refusal": None,             # text shown when nothing matches (None = the built-in English line)
    "test_size": 0.2,
    "seed": 42,
}


class DatasetError(Exception):
    """A problem the user can fix in dataset.yaml or the data file."""


def load_config(path: Path) -> dict:
    if not path.exists():
        raise DatasetError(f"{path} not found")
    raw = yaml.safe_load(path.read_text()) or {}  # safe_load: YAML cannot run code
    unknown = set(raw) - set(DEFAULTS)
    if unknown:
        raise DatasetError(f"unknown keys in {path.name}: {sorted(unknown)}. Allowed: {sorted(DEFAULTS)}")
    cfg = {**DEFAULTS, **raw}
    if cfg["mode"] not in MODES:
        raise DatasetError(f"mode must be one of {MODES}, got {cfg['mode']!r}")
    if not cfg["file"]:
        raise DatasetError("dataset.yaml needs a 'file:' entry")
    if cfg["retriever"] not in ("lexical", "semantic", "hybrid"):
        raise DatasetError(f"retriever must be lexical, semantic or hybrid, got {cfg['retriever']!r}")
    if cfg["fusion"] not in ("weighted", "rrf"):
        raise DatasetError(f"fusion must be weighted or rrf, got {cfg['fusion']!r}")
    if not 0 <= float(cfg["alpha"]) <= 1 or not 0 <= float(cfg["chunk_overlap"]) < 0.6:
        raise DatasetError("alpha must be 0..1 and chunk_overlap 0..0.5 (a share, e.g. 0.2)")
    return cfg


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_table(path: Path) -> pd.DataFrame:
    """CSV, TSV, XLSX or JSON (list of rows, or the common {"intents": [...]} chatbot format)."""
    suffix = path.suffix.lower()
    if suffix == ".csv":
        # utf-8-sig drops the BOM that Excel adds; sep=None sniffs ; or , automatically.
        return pd.read_csv(path, encoding="utf-8-sig", sep=None, engine="python", dtype=str)
    if suffix == ".tsv":
        return pd.read_csv(path, sep="\t", encoding="utf-8-sig", dtype=str)
    if suffix in (".xlsx", ".xls"):
        return pd.read_excel(path, dtype=str)
    if suffix == ".jsonl":
        return pd.read_json(path, lines=True, dtype=str)
    if suffix == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "intents" in data:
            return intents_to_table(data["intents"])
        if isinstance(data, dict):  # e.g. {"data": [...]} -> take the first list inside
            data = next((v for v in data.values() if isinstance(v, list)), [data])
        return pd.DataFrame(data).astype(str)
    raise DatasetError(f"unsupported table format {suffix!r} (use csv, tsv, xlsx, json, jsonl)")


def intents_to_table(intents: list[dict]) -> pd.DataFrame:
    """{"tag", "patterns", "responses"} -> one row per pattern, with the first response."""
    rows = []
    for it in intents:
        tag = it.get("tag") or it.get("intent") or "unknown"
        responses = it.get("responses") or it.get("answers") or [""]
        for p in it.get("patterns") or it.get("questions") or []:
            rows.append({"question": p, "answer": responses[0], "intent": tag})
    return pd.DataFrame(rows)


def require_columns(df: pd.DataFrame, *cols: str | None) -> None:
    for col in cols:
        if col and col not in df.columns:
            hint = difflib.get_close_matches(col, list(df.columns), n=1)
            msg = f"column {col!r} not found. Columns in the file: {list(df.columns)}"
            raise DatasetError(msg + (f". Did you mean {hint[0]!r}?" if hint else ""))


def clean_rows(df: pd.DataFrame, key_col: str, other_cols: list[str], stats: dict,
               keep_pii: tuple[str, ...] = ()) -> pd.DataFrame:
    """Drop empty rows, scrub PII from text columns (except `keep_pii`), drop duplicate keys."""
    cols = [key_col] + [c for c in other_cols if c]
    df = df[cols].copy()
    stats["rows_raw"] = len(df)
    df = df.dropna(subset=[key_col])
    for c in cols:
        df[c] = df[c].fillna("").astype(str).str.strip()
    df = df[df[key_col].map(normalize) != ""]
    stats["dropped_empty"] = stats["rows_raw"] - len(df)
    pii = 0
    examples: list[str] = []
    for c in cols:
        if c in keep_pii:
            continue
        for text in df[c]:
            examples += [e for e in (f"{m!r} in {c}" for m in find_pii(text)) if e not in examples][: 5 - len(examples)]
        scrubbed = df[c].map(scrub_pii)
        df[c] = scrubbed.map(lambda t: t[0])
        pii += int(scrubbed.map(lambda t: t[1]).sum())
    stats["pii_scrubbed"] = pii
    stats["_pii_examples"] = examples  # "_" keys are printed by train.py, never saved or served
    before = len(df)
    # Same normalised text twice adds nothing and would leak between train and test.
    df = df[~df[key_col].map(normalize).duplicated()]
    stats["dropped_duplicates"] = before - len(df)
    stats["rows_clean"] = len(df)
    if len(df) == 0:
        raise DatasetError("no usable rows left after cleaning")
    return df.reset_index(drop=True)


def load_entries(cfg: dict, root: Path) -> tuple[pd.DataFrame, dict]:
    """Returns a frame with columns `key` (text we match on), `answer`, `label`, plus stats."""
    path = (root / cfg["file"]).resolve()
    if not path.exists():
        raise DatasetError(f"dataset file not found: {path}")
    stats: dict = {"file": cfg["file"], "sha256": sha256_file(path) if path.is_file() else None}
    mode = cfg["mode"]

    if mode == "docs":
        # One document, or a folder of them (pdf, txt, md), split into passages with metadata.
        paths = sorted(p for p in path.rglob("*") if p.suffix.lower() in DOC_SUFFIXES) if path.is_dir() else [path]
        if not paths:
            raise DatasetError(f"no .pdf, .txt or .md files in {path}")
        if path.is_dir():
            stats["sha256"] = hashlib.sha256("".join(sha256_file(p) for p in paths).encode()).hexdigest()
        passages = chunk_paths(paths, root, cfg["chunk_size"], cfg["chunk_overlap"])
        pii = 0
        rows = []
        for i, p in enumerate(passages):
            text, n = scrub_pii(p.text)
            pii += n
            rows.append({"key": text, "answer": text, "label": "", "file": p.file, "page": p.page,
                         "page_end": p.page_end, "section": p.section, "chunk_id": i})
        df = pd.DataFrame(rows)
        if df.empty:
            raise DatasetError("no text could be extracted (scanned PDF without a text layer?)")
        words = df["key"].map(lambda t: len(t.split()))
        stats.update(files=[str(p.relative_to(root)) if p.is_relative_to(root) else p.name for p in paths],
                     passages=len(df), words_per_passage={"min": int(words.min()), "median": int(words.median()),
                     "max": int(words.max())}, pii_scrubbed=pii)
        stats.update(rows_raw=len(df), rows_clean=len(df), dropped_empty=0, dropped_duplicates=0)
    else:
        df = read_table(path)
        stats["columns"] = list(df.columns)
        if mode == "qa":
            require_columns(df, cfg["question_col"], cfg["answer_col"], cfg["label_col"])
            # Answers are the organisation's own text: a public helpline in an answer is not PII.
            keep = () if cfg["scrub_answers"] else (cfg["answer_col"],)
            df = clean_rows(df, cfg["question_col"], [cfg["answer_col"], cfg["label_col"]], stats, keep)
            df = df[df[cfg["answer_col"]] != ""]
            df = pd.DataFrame(
                {
                    "key": df[cfg["question_col"]],
                    "answer": df[cfg["answer_col"]],
                    "label": df[cfg["label_col"]] if cfg["label_col"] else "",
                }
            )
        elif mode == "kb":
            df = load_kb(df, cfg, stats)
        else:  # classify
            if not cfg["text_col"] or not cfg["label_col"]:
                raise DatasetError("classify mode needs text_col and label_col in dataset.yaml")
            require_columns(df, cfg["text_col"], cfg["label_col"])
            df = clean_rows(df, cfg["text_col"], [cfg["label_col"]], stats)
            df = df[df[cfg["label_col"]] != ""]
            df = pd.DataFrame({"key": df[cfg["text_col"]], "answer": "", "label": df[cfg["label_col"]]})

    df = df.reset_index(drop=True)
    for col in ("file", "page", "page_end", "section", "chunk_id", "pid", "title", "url", "date", "lang",
                "unsafe", "region", "outdated", "official"):
        if col not in df.columns:
            df[col] = None
    lengths = df["key"].map(lambda t: len(normalize(t).split()))
    stats["avg_words"] = round(float(lengths.mean()), 1)
    stats["unique_answers"] = int(df["answer"].nunique()) if mode != "classify" else 0
    if (df["label"] != "").any():
        stats["labels"] = {str(k): int(v) for k, v in df["label"].value_counts().items()}
    return df, stats


def load_kb(df: pd.DataFrame, cfg: dict, stats: dict) -> pd.DataFrame:
    """Passages with their source. Each row is answered verbatim (HTML stripped) and keeps its
    id, url, date and language. Trust flags (app/trust.py) are computed here, from rules only."""
    text_col = cfg["text_col"] or "text"
    require_columns(df, cfg["id_col"], text_col)
    opt = {k: cfg[k] if cfg[k] in df.columns else None for k in ("title_col", "url_col", "date_col", "lang_col")}
    stats["rows_raw"] = len(df)
    rows, pii, seen = [], 0, set()
    for r in df.fillna("").astype(str).to_dict("records"):
        get = lambda k: r[opt[k]].strip() if opt[k] else ""  # noqa: E731
        entry, n = trust.kb_entry(r[cfg["id_col"]], get("title_col"), r[text_col], get("url_col"), get("date_col"), get("lang_col"))
        pii += n
        if entry is None or normalize(entry["answer"]) in seen:
            continue
        seen.add(normalize(entry["answer"]))
        rows.append(entry)
    out = pd.DataFrame(rows)
    if out.empty:
        raise DatasetError("no usable passages")
    stats.update(rows_clean=len(out), dropped_empty=stats["rows_raw"] - len(out), dropped_duplicates=0, pii_scrubbed=pii,
                 unsafe={r["pid"]: r["unsafe"] for r in rows if r["unsafe"]},
                 region=[r["pid"] for r in rows if r["region"]],
                 outdated=[r["pid"] for r in rows if r["outdated"]],
                 official=sum(r["official"] for r in rows),
                 languages={str(k): int(v) for k, v in out["lang"].value_counts().items()})
    return out

