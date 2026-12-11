"""Text preprocessing shared by training and serving.

The exact same cleaning must run on the dataset (at training time) and on the
user's message (at chat time); otherwise the vectors would not be comparable.
"""

import re

# PII patterns. Scrubbed before training so personal data never enters the model (OWASP LLM02).
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
CNIC = re.compile(r"\b\d{5}-\d{7}-\d\b")  # Pakistani national ID: 12345-1234567-1
# Real phone formats only. The old catch-all (any 11-16 digits/spaces/dashes) also ate
# tables of numbers in documents ("0 1 2 3 4 5 6 7", "1500 2000 2500"), corrupting answers.
PHONE = re.compile(
    r"(?:\+92|0092|\b0)3\d{2}[\s-]?\d{7}\b"            # PK mobile: 0300-1234567, +92 300 1234567
    r"|\+\d{1,3}[\s-]?\(?\d{1,4}\)?(?:[\s-]?\d{2,4}){2,4}\b"  # international with + prefix
    r"|\b\d{3,4}-\d{3,4}-\d{3,4}(?:-\d{3,4})?\b"          # dashed: 042-111-248-248, 111-000-111
)

PUNCT = re.compile(r"[^\w\s]")  # \w is Unicode-aware, so Urdu script survives
SPACES = re.compile(r"\s+")
REPEATS = re.compile(r"(\w)\1{2,}")  # "helloooo" -> "helloo", common in chat typing


def scrub_pii(text: str) -> tuple[str, int]:
    """Replace emails, CNICs and phone numbers with placeholders. Returns (text, count)."""
    count = 0
    # CNIC first: its digits would otherwise be eaten by the phone pattern.
    for pattern, tag in ((EMAIL, "[email]"), (CNIC, "[cnic]"), (PHONE, "[phone]")):
        text, n = pattern.subn(tag, text)
        count += n
    return text, count


def find_pii(text: str) -> list[str]:
    """The strings scrub_pii would replace (for the training report only, never served)."""
    found = []
    for pattern in (EMAIL, CNIC, PHONE):
        found += pattern.findall(text)
        text = pattern.sub(" ", text)
    return found


def normalize(text: str) -> str:
    """Lowercase, drop punctuation, squeeze repeated letters and whitespace."""
    text = str(text).lower()
    text = PUNCT.sub(" ", text)
    text = REPEATS.sub(r"\1\1", text)
    return SPACES.sub(" ", text).strip()


def split_sentences(text: str) -> list[str]:
    """Naive sentence splitter (no NLP model allowed): split on . ! ? and blank lines."""
    parts = re.split(r"(?<=[.!?])\s+|\n\s*\n", text)
    return [SPACES.sub(" ", p).strip() for p in parts if p and p.strip()]


def stem(token: str) -> str:
    """Tiny rule-based stemmer: plural -s only (grades -> grade, fees -> fee, hostels -> hostel).
    Same rule on both sides (dataset and query), so even odd stems still match each other."""
    if len(token) > 3 and token.endswith("s") and not token.endswith(("ss", "us", "is")):
        return token[:-1]
    return token


def stem_tokens(text: str) -> list[str]:
    """Word tokenizer for the word-level TF-IDF: split on spaces, stem, keep words of 2+ chars."""
    return [stem(t) for t in text.split() if len(t) >= 2]


# Function words (English + Roman Urdu). Question words (what, when, how, kab, kahan, kitni,
# kaise) are deliberately NOT here: "kab" (when) vs "kitni" (how much) changes the answer.
STOPWORDS = frozenset("""
a an the is are am was were be been of to in on at for from with by and or but if so do does did
i me my we our you your it its this that these those can could will would should please
ki ka ke ko se mein me main mai hai hain hy he hn ho hu tha thi the aur ya to bhi ne pe par
wala wali wale
""".split())


def content_tokens(text: str) -> list[str]:
    """stem_tokens without function words. Used when dataset.yaml sets stopwords: true."""
    return [t for t in stem_tokens(text) if t not in STOPWORDS]
