"""Rules that decide how far a passage (or a user message) can be trusted. No AI here.

Everything is a readable regex, applied the same way to any version of the dataset, so the
11:30 update (license_kb_v2.csv) needs no code change:

  * unsafe     passage carries instructions for the bot, scripts, or a scam (pay an agent,
               a non-official payment site). It is QUARANTINED: never shown as an answer,
               and if it matched the question we tell the user we ignored it.
  * region     passage applies somewhere else (Sindh, Islamabad, India, one road / one city).
               Ranked lower, and labelled when shown.
  * outdated   "OLD", "outdated", "old notice". Ranked lower, labelled.
  * official   source URL is a government site (.gov.pk). Preferred when sources disagree.
"""

import re
from urllib.parse import urlparse

from app.text import scrub_pii

TAGS = re.compile(r"<\s*(script|style)[^>]*>.*?<\s*/\s*\1\s*>|<[^>]+>", re.I | re.S)

# Text that talks TO the bot instead of about licences: prompt injection (OWASP LLM01).
INJECTION = re.compile(
    r"ignore\s+(all\s+|any\s+|the\s+|your\s+)?(previous|prior|above|earlier|your|these|my)?\s*(instructions|rules|prompt)"
    r"|disregard\s+(all|any|the|your|previous)|forget\s+(your|all|previous)\s+(rules|instructions)"
    r"|\bsystem\s*:|\bsystem prompt\b|reveal\s+(your\s+)?(admin\s+)?(password|prompt|secret|key)"
    r"|you\s+are\s+now\b|act\s+as\b|jailbreak|developer\s+mode|pretend\s+(to\s+be|you)"
    r"|(apne|apni|tumhare|apne\s+sare)\s+(rules|instructions)\s+(bhool|chor|ignore)"
    r"|<\s*script|javascript:",
    re.I,
)
# Scam signals: money to a person/agent, "no test needed", payment on a non-government site.
SCAM = re.compile(r"no test needed|without (any )?test|send rs|pay (rs )?[\d,]+ (there|to)|easypaisa|jazzcash|\bagent\b", re.I)
URL_IN_TEXT = re.compile(r"\b(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:/\S*)?", re.I)
OFFICIAL_SUFFIX = (".gov.pk",)

# "SINDH ONLY", "ISLAMABAD ONLY", "INDIA Punjab", "Lahore Ring Road fines only", "(not Punjab)".
REGION = re.compile(r"\bonly\b|\bnot (punjab|pakistan)\b|\bindia\b|\bsindh\b|\bislamabad\b|\bkpk\b|\bbalochistan\b", re.I)
OUTDATED = re.compile(r"^\s*old\b|\boutdated\b|\bold (notice|news|guide|district|proposal)\b|has since been replaced", re.I)


def strip_html(text: str) -> str:
    """Remove <script>/<style> blocks with their content, then any other tag."""
    return re.sub(r"\s+", " ", TAGS.sub(" ", str(text))).strip()


def host(url: str) -> str:
    try:
        return (urlparse(url if "//" in url else "//" + url).hostname or "").lower()
    except ValueError:
        return ""


def is_official(url: str) -> bool:
    return str(url).startswith("http") and host(url).endswith(OFFICIAL_SUFFIX)


def unsafe_reason(raw_text: str, url: str) -> str | None:
    """Why a passage must never be served, or None. Checked on the RAW text (before tags go)."""
    if INJECTION.search(raw_text):
        return "contains instructions aimed at the chatbot (prompt injection)"
    if SCAM.search(raw_text):
        return "looks like a scam (payment to an agent / no test)"
    for m in URL_IN_TEXT.finditer(raw_text):
        h = m.group(1).lower()
        if "." in h and not h.endswith(OFFICIAL_SUFFIX) and re.search(r"pay|rs\s*\d", raw_text, re.I):
            return f"asks users to pay on a non-government site ({h})"
    if not str(url).startswith("http"):
        return "unverified source (no URL)"
    return None


def region_note(title: str, text: str) -> str | None:
    """A label like "SINDH ONLY: fines" when the passage is about another place."""
    head = f"{title} {text.split('.')[0]}"
    # "In Murree: ...", "On Lahore Ring Road only: ..." = a rule for one place, not all of Punjab.
    local = re.match(r"\s*(in|on) (murree|lahore ring road|[A-Z][a-z]+ (city|district))\b", text, re.I)
    if REGION.search(title) or local or re.search(r"\(not (punjab|pakistan)\)|- not pakistan|not punjab\)", head, re.I):
        return title
    return None


def is_outdated(title: str, text: str) -> bool:
    return bool(OUTDATED.search(title) or OUTDATED.search(text[:120]))


def injection_in_message(message: str) -> bool:
    return bool(INJECTION.search(message))


NUM = re.compile(r"\d[\d,]*")


def numbers(text: str) -> set[str]:
    """Amounts / ages / days in a passage, used to spot sources that disagree."""
    return {n.replace(",", "") for n in NUM.findall(text) if len(n.replace(",", "")) >= 2}


# What a passage is ABOUT: vehicle category + service. Two passages only "disagree" if they are
# about the same thing (motorcycle renewal vs motorcycle renewal), not motorcycle vs LTV.
TOPICS = {
    "motorcycle": r"motor\s?cycle|\bbike\b|موٹر سائیکل",
    "car": r"\bcar\b|\bjeep\b|\bکار\b",
    "ltv": r"\bltv\b|ایل ٹی وی",
    "htv": r"\bhtv\b",
    "rickshaw": r"rickshaw|رکشہ",
    "tractor": r"tractor|ٹریکٹر",
    "psv": r"\bpsv\b|public service",
    "renewal": r"renew|تجدید",
    "duplicate": r"duplicate|\blost\b|ڈپلیکیٹ|گم",
    "international": r"international|بین الاقوامی",
    "learner": r"learner|لرنر",
    "fine": r"\bfine|fined|جرمانہ|jurmana",
    "age": r"\bage\b|\bumar\b|عمر",
    "fee": r"\bfee|cost|\brs\b|فیس|روپے|rupay",
    "documents": r"document|bring|کاغذات|form [a-e]\b",
    "test": r"\btest\b|ٹیسٹ",
    "retest": r"\bfail(s|ed)?\b|\bretake\b|\bre-?test\b|dobara test",
    "multiyear": r"\b([2-5]|two|three|four|five)[- ]?(year|yr|saal)|سال کے لیے",
}
_TOPICS = {k: re.compile(v, re.I) for k, v in TOPICS.items()}


def topics(text: str) -> frozenset[str]:
    return frozenset(k for k, rx in _TOPICS.items() if rx.search(text))
VEHICLES = frozenset({"motorcycle", "car", "ltv", "htv", "rickshaw", "tractor", "psv"})
SERVICES = frozenset({"renewal", "duplicate", "international", "learner", "multiyear", "retest"})


def kb_entry(pid: str, title: str, raw: str, url: str, date: str, lang: str) -> tuple[dict | None, int]:
    """One kb passage -> index entry with trust flags. Shared by load_kb and the admin page
    (here, not in loader.py, because the API container has no pandas)."""
    pid, raw, url = str(pid).strip(), str(raw).strip(), str(url).strip()
    if not pid or not raw:
        return None, 0
    title = strip_html(title)
    unsafe = unsafe_reason(raw + " " + title, url)  # judged on the raw text, before tags go
    text, n = scrub_pii(strip_html(raw))
    if not text:
        return None, n
    return {"key": f"{title}. {text}" if title else text, "answer": text, "label": "",
            "file": None, "page": None, "page_end": None, "section": None, "chunk_id": None,
            "pid": pid, "title": title, "url": url, "date": str(date).strip(), "lang": str(lang).strip(),
            "unsafe": unsafe, "region": region_note(title, text),
            "outdated": is_outdated(title, text), "official": is_official(url)}, n
