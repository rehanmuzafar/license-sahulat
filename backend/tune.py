"""Try lexical settings (with the alpha sweep built in) and report what works best.

    python backend/tune.py [--config other.yaml]        (make tune)

Changes nothing: copy the winning values into dataset.yaml, then make index.
Score = balanced accuracy (right answers vs off-topic refused) MINUS the wrong-answer rate,
because a wrong answer is worse than "Not found in the provided data".
"""

import itertools
import sys
import warnings
from pathlib import Path

from app.evaluate import eval_retrieval
from app.index import HybridIndex
from app.loader import DatasetError, load_config, load_entries
from app.semantic import try_load

ROOT = Path(__file__).resolve().parent.parent
warnings.filterwarnings("ignore")


def main() -> int:
    config = Path(sys.argv[sys.argv.index("--config") + 1]) if "--config" in sys.argv else ROOT / "dataset.yaml"
    try:
        cfg = load_config(config)
        df, _ = load_entries(cfg, ROOT)
    except DatasetError as e:
        print(f"DATASET ERROR: {e}", file=sys.stderr)
        return 2
    if cfg["mode"] == "classify":
        print("tune.py is for qa and docs modes")
        return 1
    ood = [l.strip() for l in (ROOT / "data/ood_questions.txt").read_text().splitlines() if l.strip() and not l.startswith("#")]
    embedder, reason = try_load(cfg["embedding_model"]) if cfg["retriever"] != "lexical" else (None, "lexical")
    if embedder is None:
        print(f"(semantic off: {reason})")
    answers = df["answer"].tolist() if cfg["mode"] == "qa" else None
    grid = itertools.product([False, True], [0.0, 0.3], [0.25, 0.5] if cfg["mode"] == "qa" else [0.0])
    rows = []
    for stop, bm25, answer_w in grid:
        trial = {**cfg, "stopwords": stop, "bm25_weight": bm25, "answer_weight": answer_w}
        index = HybridIndex(trial).build(df["key"].tolist(), answers, embedder)
        result = eval_retrieval(index, df, trial, ood, ROOT)
        ret = result["retrieval"]
        best_t = max(result["threshold_sweep"], key=lambda r: r["balanced"] - r["answered_wrong"])
        sweep = ret["alpha_sweep"] or [{"alpha": "-", "fusion": "-", **ret["comparison"]["lexical"]["all"]}]
        best_a = max(sweep, key=lambda r: (r["mrr"], r["r1"]))
        all_ = ret["comparison"][index.active_mode]["all"]
        rows.append((best_t["balanced"] - best_t["answered_wrong"], all_["r1"], stop, bm25, answer_w, best_t, best_a))
        print(".", end="", flush=True)
    rows.sort(key=lambda r: (round(r[0], 3), r[1]), reverse=True)
    print(f"\n\n  score  R@1 all | stopwords bm25 answer_w | threshold right wrong | best alpha (on '{ret['alpha_basis']}')")
    for score, r1, stop, bm25, aw, t, a in rows:
        print(f"  {score * 100:5.1f}  {r1 * 100:5.1f}%  |  {str(stop).lower():5}    {bm25:.1f}   {aw:.2f}   |  {t['threshold']:.2f}  "
              f"{t['answered_correct'] * 100:5.1f}% {t['answered_wrong'] * 100:4.1f}% | {a['alpha']} {a['fusion']} MRR {a['mrr']:.3f}")
    _, _, stop, bm25, aw, t, a = rows[0]
    print(f"\nBest: stopwords: {str(stop).lower()}  bm25_weight: {bm25}  answer_weight: {aw}  threshold: {t['threshold']}"
          + (f"  alpha: {a['alpha']}  fusion: {a['fusion']}" if a["alpha"] != "-" else ""))
    print("Small datasets make this noisy: prefer settings that are good across the top rows.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
