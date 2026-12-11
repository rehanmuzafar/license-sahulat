"""Evaluation: how well does the bot do on questions it has NOT seen verbatim?

Testing a retriever on its own stored questions always gives 100%, which proves nothing.
So we test on:
  * noisy copies of each question (typos, a missing word) and heavily misspelled ones,
  * held-out paraphrases (other wordings of an answer, hidden from the search),
  * docs mode: a garbled fragment of a sentence from each passage,
  * an optional hand-written eval file (question, expected text),
  * off-topic questions (data/ood_questions.txt) to tune the "I don't know" threshold.

Metrics, for lexical vs semantic vs hybrid on the SAME queries:
  Recall@1  share of queries whose right answer is ranked first
  Recall@3  ... is in the top 3 (what the user sees with "Did you mean")
  MRR       mean of 1 / rank of the right answer (1, 0.5, 0.33, ...; 0 if not in the top 20)
"""

import csv
import random
from pathlib import Path

import numpy as np
from sklearn.metrics import accuracy_score, confusion_matrix, precision_recall_fscore_support
from sklearn.model_selection import StratifiedKFold, cross_val_score, train_test_split
from sklearn.pipeline import Pipeline
from sklearn.svm import LinearSVC

from app.engine import make_classifier
from app.text import normalize, split_sentences

THRESHOLDS = [round(t, 2) for t in np.arange(0.05, 0.81, 0.05)]
ALPHAS = [0.0, 0.25, 0.4, 0.5, 0.6, 0.75, 1.0]
TOP = 20


def perturb(text: str, rng: random.Random) -> str:
    """Simulate a real user: maybe drop a word, then make one typo."""
    words = text.split()
    if len(words) > 3 and rng.random() < 0.5:
        words.pop(rng.randrange(len(words)))
    long_words = [i for i, w in enumerate(words) if len(w) > 3]
    if long_words:
        i = rng.choice(long_words)
        w = list(words[i])
        j = rng.randrange(len(w) - 1)
        kind = rng.choice(("swap", "drop", "double"))
        if kind == "swap":
            w[j], w[j + 1] = w[j + 1], w[j]
        elif kind == "drop":
            del w[j]
        else:
            w.insert(j, w[j])
        words[i] = "".join(w)
    return " ".join(words)


def misspell(text: str, rng: random.Random) -> str:
    """A harsher user: SMS-style vowel dropping (grade -> grd) on most long words, plus a typo."""
    words = []
    for w in text.split():
        if len(w) > 3 and rng.random() < 0.6:
            w = w[0] + "".join(c for c in w[1:-1] if c not in "aeiou") + w[-1]
        words.append(w)
    return perturb(" ".join(words), rng)


def eval_classifier(texts: list[str], labels: list[str], cfg: dict, ood: list[str] | None = None) -> dict:
    """Stratified 80/20 split. Logistic regression vs a linear SVM baseline."""
    counts = {lab: labels.count(lab) for lab in set(labels)}
    if len(counts) < 2:
        return {"skipped": "need at least 2 labels"}
    # Stratify keeps class proportions equal in train and test. It needs 2+ rows per class
    # and at least one test row per class, so with many small classes the test part grows.
    test_size = max(cfg["test_size"], len(counts) / len(labels))
    if min(counts.values()) < 2 or test_size > 0.5:
        return {"skipped": "too few rows per label for a stratified split"}
    x_tr, x_te, y_tr, y_te = train_test_split(
        texts, labels, test_size=test_size, random_state=cfg["seed"], stratify=labels
    )
    lr = make_classifier().fit(x_tr, y_tr)
    pred = lr.predict(x_te)
    p, r, f1, _ = precision_recall_fscore_support(y_te, pred, average="macro", zero_division=0)
    names = sorted(counts)
    pc, rc, fc, sc = precision_recall_fscore_support(y_te, pred, labels=names, average=None, zero_division=0)

    svm = Pipeline([("features", make_classifier().named_steps["features"]), ("model", LinearSVC())])
    svm_pred = svm.fit(x_tr, y_tr).predict(x_te)
    svm_f1 = precision_recall_fscore_support(y_te, svm_pred, average="macro", zero_division=0)[2]

    # Cross-validation on the training part: is the score stable, or did one lucky split flatter us?
    folds = min(5, min(y_tr.count(lab) for lab in set(y_tr)))
    cv = None
    if folds >= 2:
        skf = StratifiedKFold(n_splits=folds, shuffle=True, random_state=cfg["seed"])
        s = cross_val_score(make_classifier(), x_tr, y_tr, cv=skf, scoring="f1_macro")
        cv = {"folds": folds, "f1_mean": round(float(s.mean()), 4), "f1_std": round(float(s.std()), 4)}

    proba = lr.predict_proba(x_te).max(axis=1)
    sweep_in = [(float(c), a == b) for c, a, b in zip(proba, pred, y_te)]
    ood_conf = [float(c) for c in lr.predict_proba(ood).max(axis=1)] if ood else []

    return {
        "classifier": {
            "model": "LogisticRegression on word(1-2) + char_wb(3-5) TF-IDF",
            "n_train": len(x_tr),
            "n_test": len(x_te),
            "accuracy": round(float(accuracy_score(y_te, pred)), 4),
            "precision_macro": round(float(p), 4),
            "recall_macro": round(float(r), 4),
            "f1_macro": round(float(f1), 4),
            "labels": names,
            "confusion_matrix": confusion_matrix(y_te, pred, labels=names).tolist(),
            "per_class": {
                n: {"precision": round(float(a), 3), "recall": round(float(b), 3), "f1": round(float(c), 3), "support": int(d)}
                for n, a, b, c, d in zip(names, pc, rc, fc, sc)
            },
            "comparison": {"logistic_regression": round(float(f1), 4), "linear_svc": round(float(svm_f1), 4)},
            "cross_validation": cv,
        },
        "threshold_sweep": sweep(sweep_in, ood_conf),
    }


def calibration_points(in_domain: list[tuple[float, bool]], ood_scores: list[float]) -> list[tuple[float, int]]:
    """(similarity, was the answer right?) pairs. Answering an off-topic question is always wrong."""
    return [(s, int(ok)) for s, ok in in_domain] + [(s, 0) for s in ood_scores]


def fit_calibrator(points: list[tuple[float, int]]):
    """Turns a raw cosine similarity into "how often were answers with this similarity right".

    Isotonic regression = the best non-decreasing step function through the points: a higher
    similarity can never mean a LOWER chance of being right. Learned only from our test sets.
    """
    from sklearn.isotonic import IsotonicRegression

    if len({y for _, y in points}) < 2:
        return None  # all right or all wrong: nothing to calibrate
    xs, ys = zip(*points)
    return IsotonicRegression(y_min=0.0, y_max=1.0, out_of_bounds="clip").fit(xs, ys)


def sweep(in_domain: list[tuple[float, bool]], ood_scores: list[float]) -> list[dict]:
    """For each threshold: how many real questions get a correct answer, how many get a
    wrong one, and how many off-topic questions are correctly refused."""
    rows = []
    n = max(1, len(in_domain))
    for t in THRESHOLDS:
        correct = sum(1 for s, ok in in_domain if s >= t and ok) / n
        wrong = sum(1 for s, ok in in_domain if s >= t and not ok) / n
        rejected = sum(1 for s in ood_scores if s < t) / len(ood_scores) if ood_scores else None
        balanced = (correct + rejected) / 2 if rejected is not None else correct
        rows.append(
            {
                "threshold": t,
                "answered_correct": round(correct, 4),
                "answered_wrong": round(wrong, 4),
                "ood_rejected": None if rejected is None else round(rejected, 4),
                "balanced": round(balanced, 4),
            }
        )
    return rows


def build_queries(df, cfg: dict, root: Path) -> list[dict]:
    """[{set, query, gold: set of row ids, hide: row id or None}]"""
    rng = random.Random(cfg["seed"])
    keys, answers = df["key"].tolist(), df["answer"].tolist()
    queries: list[dict] = []
    if cfg["mode"] == "qa":
        same = {}
        for i, a in enumerate(answers):
            same.setdefault(a, set()).add(i)
        for i, (q, a) in enumerate(zip(keys, answers)):
            queries.append({"set": "typos", "query": perturb(q, rng), "gold": same[a], "hide": None})
            queries.append({"set": "misspelled", "query": misspell(q, rng), "gold": same[a], "hide": None})
        # Held-out paraphrases: hide one wording of each multi-wording answer from the search.
        for ids in same.values():
            if len(ids) >= 2:
                i = rng.choice(sorted(ids))
                queries.append({"set": "held-out", "query": keys[i], "gold": ids - {i}, "hide": i})
    else:  # docs: a garbled piece of a sentence from each passage
        norm = [normalize(k) for k in keys]
        for i, chunk in enumerate(keys):
            sentences = [x for x in split_sentences(chunk) if len(x.split()) >= 6]
            if not sentences:
                continue
            sentence = rng.choice(sentences)
            words = sentence.split()
            piece = " ".join(words[: max(5, int(len(words) * 0.6))])
            gold = {j for j, t in enumerate(norm) if normalize(sentence) in t} or {i}
            queries.append({"set": "fragments", "query": perturb(piece, rng), "gold": gold, "hide": None})
    if cfg.get("eval_file") and cfg["mode"] == "kb":
        # The organisers' format: query, expected_ids ("L03;L18"). No expected id = the bot
        # must refuse (unanswerable / injection / privacy): those join the off-topic set.
        pids = df["pid"].tolist()
        with open(root / cfg["eval_file"], encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                q = (row.get("query") or row.get("question") or "").strip()
                ids = {x.strip() for x in (row.get("expected_ids") or "").split(";") if x.strip()}
                gold = {j for j, p in enumerate(pids) if p in ids}
                if q:
                    queries.append({"set": "eval file", "query": q, "gold": gold, "hide": None,
                                    "type": row.get("type", ""), "id": row.get("id", "")})
    elif cfg.get("eval_file"):
        target = answers if cfg["mode"] == "qa" else keys
        norm_t = [normalize(t) for t in target]
        with open(root / cfg["eval_file"], encoding="utf-8-sig") as f:
            for row in csv.DictReader(f):
                expected = normalize(row.get("expected", ""))
                gold = {j for j, t in enumerate(norm_t) if expected and expected in t}
                if gold and row.get("question", "").strip():
                    queries.append({"set": "eval file", "query": row["question"].strip(), "gold": gold, "hide": None})
    return queries


def rank_of_gold(order: np.ndarray, gold: set, answers: list[str]) -> int | None:
    """1-based rank of the first right entry, counting each distinct answer once."""
    seen: list[str] = []
    for i in order[: TOP * 3]:
        a = answers[i]
        if a in seen:
            continue
        seen.append(a)
        if i in gold:
            return len(seen)
        if len(seen) >= TOP:
            return None
    return None


def eval_retrieval(index, df, cfg: dict, ood: list[str], root: Path) -> dict:
    answers = df["answer"].tolist()
    queries = build_queries(df, cfg, root)
    # Eval rows with no right passage are "must refuse" questions: score them like off-topic ones.
    ood = ood + [q["query"] for q in queries if not q["gold"]]
    queries = [q for q in queries if q["gold"]]
    texts = [q["query"] for q in queries] + ood
    lex = [index.lexical_scores(t) for t in texts]
    sem = None
    if index.embedder is not None:
        vecs = index.embedder.encode([index.semantic_text(t) for t in texts])
        sem = [index.semantic_scores(q_vec=v) for v in vecs]
    modes = ["lexical"] + (["semantic", "hybrid"] if sem is not None else [])
    n_in = len(queries)

    def run(mode, fusion=None, alpha=None):
        ranks, tops = [], []
        for k, q in enumerate(texts):
            rank_s, abs_s = index.fuse(lex[k], sem[k] if sem else None, mode, fusion, alpha)
            rank_s, abs_s = rank_s.copy(), abs_s.copy()
            if k < n_in and queries[k]["hide"] is not None:
                rank_s[queries[k]["hide"]] = -np.inf
                abs_s[queries[k]["hide"]] = -np.inf
            order = np.argsort(-rank_s)
            tops.append(float(abs_s[order[0]]))
            ranks.append(rank_of_gold(order, queries[k]["gold"], answers) if k < n_in else None)
        return ranks, tops

    def summary(ranks: list, subset: list[int]) -> dict:
        rs = [ranks[i] for i in subset]
        n = len(rs)
        if not n:
            return {"r1": None, "r3": None, "r5": None, "mrr": None, "n": 0}
        return {"r1": round(sum(r == 1 for r in rs) / n, 4), "r3": round(sum(r is not None and r <= 3 for r in rs) / n, 4),
                "r5": round(sum(r is not None and r <= 5 for r in rs) / n, 4),
                "mrr": round(sum(1 / r for r in rs if r) / n, 4), "n": n}

    sets = list(dict.fromkeys(q["set"] for q in queries))
    by_set = {name: [i for i, q in enumerate(queries) if q["set"] == name] for name in sets}
    comparison, results = {}, {}
    for mode in modes:
        results[mode] = run(mode)
        ranks = results[mode][0]
        comparison[mode] = {"all": summary(ranks, list(range(n_in))), **{name: summary(ranks, ids) for name, ids in by_set.items()}}

    # Alpha sweep (hybrid only): same cached scores, different weights. Cheap.
    # Judged on PARAPHRASED questions when we have them: fragments and typo'd copies reuse the
    # passage's own words, which always favours lexical search and would push alpha to 0.
    basis = next((b for b in ("eval file", "held-out") if b in by_set), "all")
    alpha_sweep = []
    if sem is not None:
        for alpha in ALPHAS:
            for fusion in ("weighted", "rrf"):
                ranks, tops = run("hybrid", fusion, alpha)
                s = summary(ranks, by_set.get(basis, list(range(n_in))))
                alpha_sweep.append({"alpha": alpha, "fusion": fusion, **s})

    active = index.active_mode
    ranks, tops = results[active]
    in_domain = [(tops[i], ranks[i] == 1) for i in range(n_in)]
    ood_scores = tops[n_in:]
    return {
        "retrieval": {"active_mode": active, "fusion": index.fusion, "alpha": index.alpha, "sets": sets,
                      "comparison": comparison, "alpha_sweep": alpha_sweep, "alpha_basis": basis,
                      "fallback_reason": index.fallback_reason},
        "threshold_sweep": sweep(in_domain, ood_scores),
        "_calibration": calibration_points(in_domain, ood_scores),
    }
