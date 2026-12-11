"""Spelling correction learned from the dataset's own vocabulary (no dictionary, no model).

Users type "grd kiasy calkulate huta hyn" for "grade kaise calculate hota hain".
None of those words is in the TF-IDF vocabulary, so the word-level match is 0.
For every unknown word we look for a known word that is "close":

0. Same word, other ending: crash -> crashing, book -> books (keeps real words intact).
1. Consonant skeleton (a Soundex-like key): keep the first letter, drop the vowels
   (a e i o u y) after it, squeeze repeats.  grd/grade -> "grd", hyn/hain -> "hn",
   huta/hota -> "ht", kiasy/kaise -> "ks". Roman Urdu and SMS spelling mostly change
   vowels, so this catches most variants. Ties go to the word most frequent in the data,
   and the lengths must be within 2 letters (car is not career).
2. Abbreviation: the typed letters appear, in order, inside a known word with the same
   first letter (admsn -> admission, docs -> documents, reqs -> requirements). Only for
   typed words of 4+ letters that are 40-75% as long as the known word, and not a plain
   prefix (make is not makeup).
3. Otherwise, for words of 5+ letters, edit similarity (difflib ratio >= 0.8):
   calkulate -> calculated.

At word level the correction replaces the typo; the character n-grams see both spellings
(see Retriever.prepare). Everything here is built from the training data.
"""

import difflib
import re
from collections import Counter

VOWELS = re.compile(r"[aeiouy]")
REPEATS = re.compile(r"(.)\1+")
SUFFIXES = ("s", "es", "ing", "ed", "er", "ion")


def skeleton(word: str) -> str:
    return REPEATS.sub(r"\1", word[0] + VOWELS.sub("", word[1:]))


def is_abbreviation(short: str, word: str) -> bool:
    """True if `short` is `word` with letters left out: same first letter, rest in order."""
    # Between 40% and 75% of the word: a real shorthand drops several letters (admsn/admission,
    # docs/documents); one missing letter is a typo or a different word (kaun is not karun).
    if short[0] != word[0] or not 0.4 * len(word) <= len(short) <= 0.75 * len(word):
        return False
    # A plain prefix is usually a different word (make/makeup, book/booking), not a shorthand.
    if word.startswith(short):
        return False
    rest = iter(word)
    return all(ch in rest for ch in short)  # `in` on an iterator consumes it: an in-order check


class Speller:
    def fit(self, texts: list[str]) -> "Speller":
        """texts must already be normalize()d."""
        return self.from_counts(Counter(t for text in texts for t in text.split() if len(t) >= 2 and not t.isdigit()))

    def from_counts(self, counts: Counter | dict) -> "Speller":
        """Rebuild from word counts alone (that is all the index stores on disk)."""
        counts = Counter(counts)
        self.vocab = dict(counts)
        self.words = sorted(counts)
        by_key: dict[str, list[str]] = {}
        for word, _ in counts.most_common():  # most frequent first, so it is tried first
            key = skeleton(word)
            if len(key) >= 2:
                by_key.setdefault(key, []).append(word)
        self.by_skeleton = by_key
        self.by_frequency = [w for w, _ in counts.most_common()]
        return self

    def correct(self, word: str) -> str | None:
        """A known word for an unknown one, or None. Short words and numbers are left alone."""
        if word in self.vocab or len(word) < 3 or word.isdigit():
            return None
        # A known word that is this word + a grammar ending: crash -> crashing, book -> books.
        # Checked first, so a real word is never "corrected" into a different one (crash -> cash).
        for suffix in SUFFIXES if len(word) >= 4 else ():  # 3 letters is too short (car + d = card)
            if word + suffix in self.vocab:
                return word + suffix
        key = skeleton(word)
        for candidate in self.by_skeleton.get(key, []):
            # People drop letters, they rarely add them: the known word may be up to 2 letters
            # longer (grd -> grade) but not shorter (poem is not pm), and car is not career.
            if -1 <= len(candidate) - len(word) <= 2:
                return candidate
        if len(word) < 4:  # short words are too easy to "correct" wrongly (won -> on, cup -> up)
            return None
        for candidate in self.by_frequency:
            if is_abbreviation(word, candidate):
                return candidate
        if len(word) < 5:
            return None
        close = difflib.get_close_matches(word, self.words, n=1, cutoff=0.8)
        return close[0] if close else None

    def corrections(self, tokens: list[str]) -> dict[str, str]:
        """{typed: corrected} for the tokens we could fix."""
        return {t: fix for t in tokens if (fix := self.correct(t))}
