"""Lexical search (TF-IDF, built from scratch on the dataset) plus an optional classifier.
The semantic half of the hybrid search lives in semantic.py / index.py.

No generation happens anywhere. Every answer the bot gives is a row (or a
passage) that already exists in the dataset, picked by cosine similarity.
"""

import numpy as np
from rank_bm25 import BM25Okapi
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics.pairwise import linear_kernel
from sklearn.pipeline import FeatureUnion, Pipeline

from app.spelling import Speller
from app import romanur
from app.text import content_tokens, normalize, stem_tokens


STEM = True  # module switch, so the ablation can compare with/without


def word_vectorizer(stem: bool | None = None, stopwords: bool = False) -> TfidfVectorizer:
    # Unigrams + bigrams: "hostel fee" carries more meaning than "hostel" and "fee" apart.
    # sublinear_tf uses 1 + log(tf) so a word repeated 5 times does not count 5x.
    # Input is already normalize()d; the tokenizer only splits and stems (grades -> grade).
    if STEM if stem is None else stem:
        # Stopwords: in a 100-row dataset IDF cannot learn that "ki" or "and" mean nothing.
        # Optional, because on our test sets it helped one dataset and hurt two (make tune decides).
        return TfidfVectorizer(tokenizer=content_tokens if stopwords else stem_tokens, token_pattern=None, lowercase=False,
                               ngram_range=(1, 2), sublinear_tf=True)
    return TfidfVectorizer(analyzer="word", ngram_range=(1, 2), sublinear_tf=True)


def char_vectorizer() -> TfidfVectorizer:
    # Character 3-5 grams inside word boundaries: "admision" and "admission" still share
    # most grams, so typos and Roman Urdu spellings (kya / kia) still match.
    return TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), sublinear_tf=True)


class Retriever:
    """Finds the dataset entries most similar to a query.

    sim(a, b) = w_word * cos(word tf-idf) + w_char * cos(char tf-idf)
    score     = (1 - w_answer) * sim(query, question) + w_answer * sim(query, answer)
                [optionally blended with BM25]
    All weights add up to 1, so the score stays between 0 and 1 and can be compared
    with a fixed threshold.

    * Answer text: "hostel charges?" shares words with the ANSWER ("a shared room costs
      Rs. 18,000 ... hostel") even when no stored question says "charges".
      Held-out paraphrases, top-1: 42% -> 61% (tune.py).
    * Spelling: unknown query words are corrected against the dataset's own vocabulary
      (spelling.py). Heavily misspelled questions, top-1: 90% -> 99%.
      Replacing the typo at word level (instead of adding the fix) raised the score of
      "admsn ky liye docs" from 0.29 to 0.32 with no loss elsewhere.
    * Tried and rejected (worse on held-out data): score = max(question match, blend)
      dropped paraphrase top-1 to 24%; down-weighting the word cosine when query words
      are unknown let 4% more off-topic questions through.
    """

    roman = True  # append English glosses of Roman Urdu words (app/romanur.py)

    def __init__(self, word_weight=0.5, char_weight=0.5, bm25_weight=0.0, answer_weight=0.0, spell=True,
                 stopwords=False):
        self.w_word = word_weight / (word_weight + char_weight)
        self.w_char = char_weight / (word_weight + char_weight)
        self.w_bm25 = bm25_weight
        self.w_answer = answer_weight
        self.spell = spell
        self.stopwords = stopwords

    @classmethod
    def from_config(cls, cfg: dict) -> "Retriever":
        return cls(cfg["word_weight"], cfg["char_weight"], cfg["bm25_weight"], cfg["answer_weight"],
                   spell=cfg["spell_correct"], stopwords=cfg["stopwords"])

    def fit(self, texts: list[str], answers: list[str] | None = None) -> "Retriever":
        questions = [normalize(t) for t in texts]
        answers_n = [normalize(a) for a in answers] if answers is not None and self.w_answer > 0 else None
        # The vocabulary (and IDF) is learned from questions + answers, so answer-only words count too.
        corpus = questions + (answers_n or [])
        self.word_vec = word_vectorizer(stopwords=self.stopwords).fit(corpus)
        self.char_vec = char_vectorizer().fit(corpus)
        # TfidfVectorizer L2-normalises every row, so a dot product IS the cosine similarity.
        self.word_matrix = self.word_vec.transform(questions)
        self.char_matrix = self.char_vec.transform(questions)
        self.answer_word = self.word_vec.transform(answers_n) if answers_n else None
        self.answer_char = self.char_vec.transform(answers_n) if answers_n else None
        self.bm25 = BM25Okapi([t.split() or [""] for t in questions]) if self.w_bm25 > 0 else None
        self.speller = Speller().fit(corpus)
        return self

    def prepare(self, query: str) -> tuple[str, str, dict[str, str]]:
        """normalize + spelling fixes. Returns (text for word TF-IDF, text for char TF-IDF, fixes).

        Word level: the corrected word REPLACES the typo ("admsn" would only dilute the vector).
        Char level: both spellings, so the typed letters still count.
        """
        q = normalize(query)
        tokens = q.split()
        # Roman Urdu words we know are glossed in English, and never "spell-corrected" into
        # some unrelated English word of the dataset.
        extra = romanur.glosses(tokens) if self.roman else []
        known = set(romanur.GLOSSARY) if self.roman else set()
        fixes = self.speller.corrections([t for t in tokens if t not in known]) if self.spell else {}
        word_text = " ".join([fixes.get(t, t) for t in tokens] + extra)
        char_text = " ".join(tokens + list(fixes.values()))
        return word_text, char_text, fixes

    def scores(self, query: str) -> np.ndarray:
        word_q, char_q, _ = self.prepare(query)
        if not word_q:
            return np.zeros(self.word_matrix.shape[0])
        qw, qc = self.word_vec.transform([word_q]), self.char_vec.transform([char_q])

        def sim(word_m, char_m):
            return self.w_word * linear_kernel(qw, word_m).ravel() + self.w_char * linear_kernel(qc, char_m).ravel()

        score = sim(self.word_matrix, self.char_matrix)
        if self.answer_word is not None:
            score = (1 - self.w_answer) * score + self.w_answer * sim(self.answer_word, self.answer_char)
        if self.bm25 is not None:
            raw = self.bm25.get_scores(word_q.split())
            # BM25 is unbounded, so scale it to 0..1 relative to the best match.
            score = (1 - self.w_bm25) * score + self.w_bm25 * (raw / raw.max() if raw.max() > 0 else raw)
        return score

    def search(self, query: str, k: int = 3) -> list[tuple[int, float]]:
        s = self.scores(query)
        top = np.argsort(-s)[:k]
        return [(int(i), float(s[i])) for i in top]

    def explain(self, query: str, idx: int, limit: int = 8) -> list[dict]:
        """Query words with their TF-IDF weight, and how much each added to the match."""
        q = self.word_vec.transform([self.prepare(query)[0]])  # word-level text
        question = self.word_matrix[idx]
        answer = self.answer_word[idx] if self.answer_word is not None else None
        names = self.word_vec.get_feature_names_out()
        out = []
        for j, w in zip(q.indices, q.data):
            # This term's share of the word cosine (query weight x document weight).
            contribution = float(w * question[0, j])
            if answer is not None:
                contribution = (1 - self.w_answer) * contribution + self.w_answer * float(w * answer[0, j])
            out.append({"term": names[j], "weight": round(float(w), 4), "contribution": round(contribution, 4)})
        out.sort(key=lambda d: (d["contribution"], d["weight"]), reverse=True)
        return out[:limit]


def make_classifier(alpha: float = 0.25) -> Pipeline:
    """Word + char TF-IDF features feeding a logistic regression.

    Logistic regression gives real probabilities (softmax), which we show as the
    confidence. class_weight="balanced" stops big classes from drowning small ones.
    alpha is the L2 regularisation strength (= 1/C): higher alpha, simpler model, less overfitting.
    """
    # No stemming here: measured on the sample, it helped retrieval but cost the classifier
    # 8 points of accuracy (83% -> 75%), since plural/singular can carry label signal.
    features = FeatureUnion([("word", word_vectorizer(stem=False)), ("char", char_vectorizer())])
    model = LogisticRegression(alpha=alpha, max_iter=3000, class_weight="balanced")
    return Pipeline([("features", features), ("model", model)])


def explain_classifier(pipe: Pipeline, text: str, label: str, limit: int = 8) -> list[dict]:
    """Words in the text that pushed the prediction towards `label` (tf-idf x coefficient)."""
    word_vec = pipe.named_steps["features"].transformer_list[0][1]
    model = pipe.named_steps["model"]
    classes = list(model.classes_)
    # Binary LR stores one coefficient row for the positive class; flip it for the other.
    if len(classes) == 2:
        row = model.coef_[0] * (1 if label == classes[1] else -1)
    else:
        row = model.coef_[classes.index(label)]
    x = word_vec.transform([normalize(text)])
    names = word_vec.get_feature_names_out()
    out = [
        {"term": names[j], "weight": round(float(w), 4), "contribution": round(float(w * row[j]), 4)}
        for j, w in zip(x.indices, x.data)
    ]
    out.sort(key=lambda d: d["contribution"], reverse=True)
    return out[:limit]
