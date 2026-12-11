"""Roman Urdu -> English glossary for the QUERY side (no AI: a hand-written lookup table).

Why: most passages are English. "licence banwane ke liye kitni umar chahiye" shares almost no
words with "Minimum age for a learner permit", so TF-IDF/BM25 score it near zero, and the
embedding models know Roman Urdu badly. We keep the user's words and APPEND the English
meaning ("umar" -> "age"), so both the lexical and the semantic search see it.
Common misspellings are listed as their own keys (fis, lisens, motrsaikal).
"""

GLOSSARY: dict[str, str] = {}

_GROUPS = {
    "age minimum": "umar umr umer umur",
    "year years": "saal sal saalon",
    "days": "din dinon",
    "months": "mahine mahina mahinay mahiny",
    "fee cost": "fees fis fess fes feez fee",
    "how much": "kitni kitna kitne kitny kitnay",
    "how": "kaise kesy kaisay kese kaisy kaisey",
    "what": "kya kia kiya",
    "where": "kahan kahaan kidhar",
    "when": "kab",
    "make apply get": "banwane banwana banwaun banwain banwayen banana banwa bnwana bnwane",
    "licence": "lisens lysens laisens laicense lisence lesens license licens lycense",
    "motorcycle": "motrsaikal motorsaikal motarsaikal motersycle motorsycle motrcycle bike baik moterbike",
    "car vehicle": "gari gaari gaadi gadi",
    "documents": "kaghzat kagzat kaghazat kagzaat kaghzaat",
    "fine penalty": "jurmana jurmaana jurmane challan chalan",
    "renewal renew": "tajdeed tajdid",
    "lost duplicate": "gum gumshuda",
    "both combined more than one category": "dono donon",
    "together": "saath sath",
    "again retake retest": "dobara dubara",
    "home": "ghar",
    "abroad overseas": "bahar bairon bairoon",
    "real original verify": "asli asal",
    "fake": "naqli jaali jali",
    "required": "chahiye chahye chaiye zaroori zaruri",
    "after": "baad bad",
    "before": "pehle pehly",
    "without": "bina baghair beghair bager",
    "test exam": "imtihan imtehan",
    "learner permit": "larnar lernar",
    "expired": "khatam expire",
    "phone mobile": "mobail",
    "which": "konsa kaunsa kaun kon konsi kaunsi",
    "pay": "jama",
    "fail": "fail feil",
}
for english, words in _GROUPS.items():
    for w in words.split():
        GLOSSARY[w] = english


def glosses(tokens: list[str]) -> list[str]:
    """English words to append for the Roman Urdu tokens of a (normalised) query."""
    out: list[str] = []
    for t in tokens:
        g = GLOSSARY.get(t)
        if g and g not in out:
            out.append(g)
    return out
