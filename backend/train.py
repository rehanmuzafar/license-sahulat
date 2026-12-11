"""Build the search index from dataset.yaml, evaluate it, and save it.

    python backend/train.py                    (make index)
    python backend/train.py --config other.yaml --out /tmp/x

qa / docs mode -> backend/models/: index.json, *.npz, *.npy, manifest.json, index.sha256
                  (no pickle; every file hash-checked before the API loads it)
classify mode  -> backend/models/model.joblib + model.sha256 (pickle, hash-checked)
Both write metrics.json (shown on /lab).
"""

import argparse
import hashlib
import json
import math
import platform
import random
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy
import sklearn

from app.engine import make_classifier
from app.evaluate import eval_classifier, eval_retrieval, fit_calibrator
from app.index import HybridIndex
from app.loader import DatasetError, load_config, load_entries

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "backend" / "models"
OOD_FILE = ROOT / "data" / "ood_questions.txt"
INDEX_FILES = ("index.json", "manifest.json", "index.sha256", "word.npz", "char.npz", "answer_word.npz",
               "answer_char.npz", "emb_key.npy", "emb_answer.npy", "emb_sent.npy", "sent_owner.npy", "classifier.joblib")


def pct(x) -> str:
    return "  -  " if x is None else f"{x * 100:5.1f}%"


def clean(value):
    """JSON-safe: pandas turns missing numbers into NaN."""
    if isinstance(value, float) and math.isnan(value):
        return None
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return value


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--config", default=str(ROOT / "dataset.yaml"))
    ap.add_argument("--out", default=str(MODELS))
    args = ap.parse_args()

    started = time.perf_counter()
    try:
        cfg = load_config(Path(args.config))
        df, stats = load_entries(cfg, ROOT)
    except DatasetError as e:
        print(f"\nDATASET ERROR: {e}\n", file=sys.stderr)
        return 2

    mode = cfg["mode"]
    keys, answers, labels = df["key"].tolist(), df["answer"].tolist(), df["label"].tolist()
    has_labels = any(labels)
    ood = [l.strip() for l in OOD_FILE.read_text().splitlines() if l.strip() and not l.startswith("#")] if OOD_FILE.exists() else []

    print(f"\n== Dataset: {stats['file']}  (mode: {mode})")
    if mode == "docs":
        w = stats["words_per_passage"]
        print(f"   {len(stats['files'])} file(s) -> {stats['passages']} passages, words per passage min {w['min']} / median {w['median']} / max {w['max']}"
              f"   (chunk_size {cfg['chunk_size']}, overlap {cfg['chunk_overlap']:.0%}, PII scrubbed {stats['pii_scrubbed']})")
    else:
        print(f"   rows raw {stats['rows_raw']}  ->  clean {stats['rows_clean']}"
              f"   (empty dropped {stats['dropped_empty']}, duplicates dropped {stats['dropped_duplicates']}, PII scrubbed {stats['pii_scrubbed']})")
        print(f"   avg words per entry {stats['avg_words']}   unique answers {stats['unique_answers']}")
    for example in stats.pop("_pii_examples", []):
        print(f"   scrubbed: {example}   (public numbers in answers? set scrub_answers: false)")
    if "labels" in stats:
        print(f"   labels ({len(stats['labels'])}): " + ", ".join(f"{k}={v}" for k, v in stats["labels"].items()))

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    metrics: dict = {"mode": mode, "threshold": cfg["threshold"], "dataset": stats}
    trained_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    rng = random.Random(cfg["seed"])
    sample = [k for k in keys if 3 <= len(k.split()) <= 14] or keys
    suggestions = rng.sample(sample, min(12, len(sample)))

    # ---- classifier (classify mode, or intent labels in qa mode) ----
    classifier = None
    if has_labels:
        result = eval_classifier(keys, labels, cfg, ood if mode == "classify" else None)
        if mode == "classify":
            metrics.update(result)
        else:
            metrics["classifier"] = result.get("classifier")
        if "skipped" in result:
            print(f"\n   classifier evaluation skipped: {result['skipped']}")
        if len(set(labels)) >= 2:
            classifier = make_classifier().fit(keys, labels)  # final fit on ALL rows

    if mode == "classify":
        for name in INDEX_FILES:  # never leave an old index next to a classify model
            (out / name).unlink(missing_ok=True)
        bundle = {"mode": mode, "threshold": cfg["threshold"], "smalltalk": cfg["smalltalk"], "entries": [],
                  "classifier": classifier, "suggestions": suggestions, "trained_at": trained_at}
        path = out / "model.joblib"
        joblib.dump(bundle, path, compress=3)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        (out / "model.sha256").write_text(f"{digest}  model.joblib\n")
        model_info = {"format": "joblib", "sha256": digest, "size_kb": round(path.stat().st_size / 1024, 1)}
    else:
        # ---- search index: lexical + semantic, then evaluate on held-out / perturbed queries ----
        t = time.perf_counter()
        index = HybridIndex(cfg).build(keys, answers if mode == "qa" else None)
        build_s = time.perf_counter() - t
        if index.fallback_reason:
            print(f"\n   WARNING: semantic search disabled, running lexical only: {index.fallback_reason}")
        print(f"\n== Index: {index.active_mode}"
              + (f" ({index.fusion}, alpha {index.alpha}) with {index.embedder.name}" if index.embedder else "")
              + f", built in {build_s:.1f}s")
        metrics.update(eval_retrieval(index, df, cfg, ood, ROOT))
        points = metrics.pop("_calibration", None)
        calibrator = fit_calibrator(points) if points else None
        cal = None if calibrator is None else {"x": calibrator.X_thresholds_.tolist(), "y": calibrator.y_thresholds_.tolist()}
        if cal:
            metrics["calibration"] = {str(x): round(float(numpy.interp(x, cal["x"], cal["y"])), 3) for x in (0.2, 0.3, 0.4, 0.5, 0.6)}
        if mode == "docs":  # passages are too long to be chips: use their opening words
            suggestions = [" ".join(k.split()[:8]) + "…" for k in rng.sample(keys, min(12, len(keys)))]
        if mode == "kb":  # chips: titles of safe, current, Punjab-wide passages
            ok = df[~df["unsafe"].astype(bool) & ~df["region"].astype(bool) & ~df["outdated"].astype(bool)]
            pool = [t for t in ok["title"].tolist() if 2 <= len(t.split()) <= 8]
            suggestions = rng.sample(pool, min(12, len(pool)))
        meta_cols = ["key", "answer", "label", "file", "page", "page_end", "section", "chunk_id"]
        if mode == "kb":
            meta_cols += ["pid", "title", "url", "date", "lang", "unsafe", "region", "outdated", "official"]
        entries = [{c: clean(r[c]) for c in meta_cols} for r in df[meta_cols].to_dict("records")]
        extra_files = {}
        if classifier is not None:
            extra_files["classifier.joblib"] = out / "classifier.joblib"
            joblib.dump(classifier, extra_files["classifier.joblib"], compress=3)
        else:
            (out / "classifier.joblib").unlink(missing_ok=True)
        extra = {"mode": mode, "threshold": cfg["threshold"], "smalltalk": cfg["smalltalk"],
                 "ambiguity_margin": cfg["ambiguity_margin"], "refusal": cfg["refusal"], "entries": entries, "suggestions": suggestions,
                 "calibrator": cal, "trained_at": trained_at}
        digest = index.save(out, extra, extra_files)
        size = sum((out / n).stat().st_size for n in INDEX_FILES if (out / n).exists())
        model_info = {"format": "index", "sha256": digest, "size_kb": round(size / 1024, 1),
                      "word_features": len(index.lexical.word_vec.vocabulary_),
                      "char_features": len(index.lexical.char_vec.vocabulary_),
                      "embedding": None if index.embedder is None else
                          {"model": index.embedder.name, "revision": index.embedder.revision[:12], "dim": int(index.emb_key.shape[1])},
                      "weights": {k: cfg[f"{k}_weight"] for k in ("word", "char", "answer", "bm25")} | {"alpha": cfg["alpha"]}}

    elapsed = time.perf_counter() - started
    sweep = metrics.get("threshold_sweep") or []
    best = max(sweep, key=lambda r: r["balanced"] - r["answered_wrong"]) if sweep else None
    metrics.update(
        recommended_threshold=best["threshold"] if best else None,
        trained_at=trained_at,
        training_seconds=round(elapsed, 2),
        suggestions=suggestions,
        model=model_info,
        versions={"python": platform.python_version(), "sklearn": sklearn.__version__, "numpy": numpy.__version__},
        ood_questions=len(ood),
    )
    (out / "metrics.json").write_text(json.dumps(metrics, indent=2, ensure_ascii=False))

    # ---- report ----
    ret = metrics.get("retrieval")
    if ret:
        print("\n== Retrieval quality   R@1 = right answer first, R@3 / R@5 = in top 3 / 5, MRR = mean 1/rank")
        sets = ["all"] + ret["sets"]
        print("   " + f"{'':9}" + "".join(f"{s[:16]:>32}" for s in sets))
        print("   " + f"{'':9}" + "".join(f"{'R@1':>8}{'R@3':>8}{'R@5':>8}{'MRR':>8}" for _ in sets))
        for m, rows in ret["comparison"].items():
            mark = " *" if m == ret["active_mode"] else "  "
            print(f"   {m:7}{mark}" + "".join(f"{pct(rows[s]['r1']):>8}{pct(rows[s]['r3']):>8}{pct(rows[s]['r5']):>8}{rows[s]['mrr'] or 0:>8.3f}" for s in sets))
        print("   " + f"{'n':9}" + "".join(f"{ret['comparison']['lexical'][s]['n']:>32}" for s in sets) + "     (* = in use)")
        if ret["alpha_sweep"]:
            top = sorted(ret["alpha_sweep"], key=lambda r: (r["mrr"], r["r1"]), reverse=True)[:3]
            print(f"   best hybrid settings (judged on '{ret['alpha_basis']}'): "
                  + " | ".join(f"alpha {r['alpha']} {r['fusion']}: R@1 {pct(r['r1'])} MRR {r['mrr']:.3f}" for r in top))
            if ret["alpha_basis"] == "all":
                print("   NOTE: no paraphrased questions to judge alpha on (only fragments/typos, which favour lexical).\n"
                      "         Write 10-15 real questions in an eval_file (question,expected) for a fair choice.")
    clf = metrics.get("classifier")
    if clf:
        print(f"\n== Classifier  (stratified split: {clf['n_train']} train / {clf['n_test']} test)")
        print(f"   accuracy {pct(clf['accuracy'])}  precision {pct(clf['precision_macro'])}  "
              f"recall {pct(clf['recall_macro'])}  F1 {pct(clf['f1_macro'])}  (macro)")
        cmp = clf["comparison"]
        print(f"   F1 logistic regression {pct(cmp['logistic_regression'])}   vs linear SVM {pct(cmp['linear_svc'])}")
        if clf["cross_validation"]:
            cv = clf["cross_validation"]
            print(f"   {cv['folds']}-fold CV F1 {pct(cv['f1_mean'])} ± {cv['f1_std'] * 100:.1f}")
    if metrics.get("calibration"):
        print("\n== Calibrated confidence (share of test answers that were right, by score)")
        print("   " + "   ".join(f"score {k} -> {v * 100:.0f}%" for k, v in metrics["calibration"].items()))
    if sweep:
        print(f"\n== Threshold sweep  (in-domain vs {len(ood)} off-topic questions)")
        print("   thresh  correct  wrong  off-topic refused  balanced")
        for r in sweep:
            mark = "  <- recommended" if r is best else ("  <- current" if abs(r["threshold"] - cfg["threshold"]) < 1e-9 else "")
            print(f"    {r['threshold']:.2f}   {pct(r['answered_correct'])} {pct(r['answered_wrong'])}     "
                  f"{pct(r['ood_rejected'])}        {pct(r['balanced'])}{mark}")
        print(f"   current threshold {cfg['threshold']}, recommended {best['threshold']} (edit dataset.yaml to change)")

    print(f"\n== Saved to {out}  ({model_info['size_kb']} KB, sha256 {digest[:16]}…)")
    print(f"   done in {elapsed:.1f}s\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
