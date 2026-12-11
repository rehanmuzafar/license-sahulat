"""Turns the search index (or a classify model) into chat replies. Used by the API.

Nothing is generated: an answer is always a dataset entry or passage, returned verbatim
with its source.
"""

import numpy as np

from app import smalltalk, trust
from app.engine import explain_classifier
from app.text import normalize, scrub_pii

FALLBACK = "Not found in the provided data. I only answer from the dataset, so I won't guess."
UNSURE = "I'm not sure I understood. Did you mean: \u201c{q}\u201d? Tap it below to get the answer."
# Scores between UNSURE_FROM x threshold and the threshold are "near misses": we don't
# answer (that would be guessing), but we offer the closest question to confirm.
UNSURE_FROM = 0.75
# kb mode
REGION_PENALTY = 0.15    # passage about another place (Sindh, India, one road) ranks this much lower
OUTDATED_PENALTY = 0.08  # passage marked OLD / outdated ranks this much lower
SERVICE_PENALTY = 0.04   # passage is about a service (renewal, duplicate...) the question does not mention
NUMBER_BOOST = 0.05      # the question names a number (950) that the passage states
CONFLICT_GAP = 0.12    # passages this close to the best one, with different numbers, = a conflict
# Places outside Punjab that users ask about. A question about one of these is only answered by a
# passage ABOUT that place (flagged region), never by a Punjab passage that merely mentions it.
FOREIGN = {"dubai", "uae", "saudi", "qatar", "oman", "uk", "england", "london", "usa", "america", "canada",
           "australia", "india", "sindh", "karachi", "hyderabad", "sukkur", "islamabad", "kpk", "peshawar",
           "balochistan", "quetta", "gilgit", "kashmir", "ajk"}
PLACES = FOREIGN | {"murree", "lahore", "ring", "rawalpindi", "faisalabad", "multan", "gujranwala", "sialkot",
                    "bahawalpur", "sargodha", "bhakkar", "kharian", "gujrat", "jhelum"}
CLARIFY = "Two answers match almost equally well. Which one did you mean? Tap it below."


class Bot:
    def __init__(self, meta: dict, index=None, classifier=None):
        """meta: mode, threshold, entries, ... (index.json, or the classify bundle)."""
        self.mode = meta["mode"]
        self.threshold = float(meta["threshold"])
        self.smalltalk = bool(meta.get("smalltalk", True))
        self.entries = meta["entries"]  # {"key", "answer", "label"} + docs: file, page, section, chunk_id
        self.index = index
        self.classifier = classifier
        self.calibration = meta.get("calibrator")  # {"x": [...], "y": [...]} step function
        self.margin = float(meta.get("ambiguity_margin", 0.0))
        self.refusal = meta.get("refusal") or FALLBACK

    def calibrated(self, score: float) -> float:
        """Raw score -> share of test answers at this score that were right (isotonic fit)."""
        if not self.calibration:
            return score
        # Capped at 99%: it is estimated from a few hundred test questions, never a guarantee.
        return min(0.99, float(np.interp(score, self.calibration["x"], self.calibration["y"])))

    def neighbours(self, a: int, b: int) -> bool:
        """Docs: consecutive passages of one file share ~20% of their text (the overlap), so a
        near-tie between them is the same content twice, not a real ambiguity."""
        if self.mode != "docs":
            return False
        ea, eb = self.entries[a], self.entries[b]
        return ea.get("file") == eb.get("file") and abs((ea.get("chunk_id") or 0) - (eb.get("chunk_id") or 0)) == 1

    def describe(self, i: int, score: float) -> dict:
        """An entry as an alternative / source: docs passages carry file, page and section."""
        e = self.entries[i]
        item = {"id": i, "question": preview(e["key"]), "answer": e["answer"], "score": round(score, 4)}
        if self.mode == "kb":
            item.update(question=e.get("title") or preview(e["key"], 70), pid=e.get("pid"), title=e.get("title"),
                        url=e.get("url") if str(e.get("url") or "").startswith("http") else None,
                        date=e.get("date"), lang=e.get("lang"), official=bool(e.get("official")),
                        region=e.get("region") or None, outdated=bool(e.get("outdated")))
        if self.mode == "docs":
            # A passage is too long to be a "Did you mean" chip: name it by its section and page.
            where = e.get("section") or preview(e["key"], 70)
            item.update(question=where + (f" (p. {e['page']})" if e.get("page") else ""), file=e.get("file"), page=e.get("page"),
                        page_end=e.get("page_end"), section=e.get("section") or None, chunk_id=e.get("chunk_id"))
        return item

    def reply(self, message: str) -> dict:
        if self.smalltalk and (hit := smalltalk.match(message)):
            return {**empty(), "answer": hit[1], "confidence": 1.0, "kind": "smalltalk"}
        if self.mode == "classify":
            return self.classify(message)
        if self.mode == "kb":
            return self.retrieve_kb(message)
        return self.retrieve(message)

    # ------------------------------------------------------------------ kb mode (AIrHack)
    def refuse(self, out: dict, warning: str | None = None) -> dict:
        out.update(answer=self.refusal, kind="fallback", fallback=True)
        if warning:
            out["warnings"].append(warning)
        return out

    def retrieve_kb(self, message: str) -> dict:
        """Passages with sources. Order of checks:
        1. the MESSAGE tries to give the bot instructions -> refuse (prompt injection, LLM01)
        2. CNIC / phone in the message -> masked before search, user warned (LLM02)
        3. search; quarantined passages (scam, hidden instructions) can never be the answer
        4. other-region and outdated passages rank lower, unless the user asked about that place
        5. a place outside Punjab (Dubai, Karachi...) with no passage about it -> refuse
        6. best score under the threshold -> refuse with the official "Maazrat" line
        7. close passages with different numbers -> sources disagree: prefer the newest
           official one, show the others, warn the user
        """
        out = {**empty(), "retriever": self.index.active_mode, "warnings": []}
        if trust.injection_in_message(message):
            out["kind"] = "blocked"
            return self.refuse(out, "This looks like an instruction to the bot (prompt injection). I only answer from the official records and never change my rules.")
        clean, n_pii = scrub_pii(message)
        if n_pii:
            # We have no personal records, and must not invite people to share them: refuse.
            out["kind"] = "privacy"
            return self.refuse(out, "Your CNIC / phone number was masked and is not stored. I cannot look up personal records; "
                                    "never share your CNIC in a chat or with an agent. Track your application on dlims.punjab.gov.pk.")
        ranking, scores = self.index.scores(clean)
        ranking = ranking.astype(float).copy()
        q = f" {normalize(clean)} "
        asked_places = {p for p in PLACES if f" {p} " in q}
        q_nums = trust.numbers(clean)
        q_services = trust.topics(clean + " " + self.index.prepare(clean)[0]) & trust.SERVICES  # incl. Roman Urdu glosses
        foreign = asked_places & FOREIGN
        blocked = []
        delta = np.zeros(len(self.entries))  # trust adjustments; they move the ranking AND the threshold decision
        for i, e in enumerate(self.entries):
            text = normalize(e["key"])
            if e.get("unsafe"):
                if scores[i] >= self.threshold:
                    blocked.append(i)
                ranking[i] = -np.inf
                continue
            if foreign and not (e.get("region") and any(p in text for p in foreign)):
                ranking[i] = -np.inf  # asked about Dubai: only a passage ABOUT Dubai may answer
                continue
            if e.get("region") and not any(p in text for p in asked_places):
                delta[i] -= REGION_PENALTY  # unless the user asked about that place (Murree, Ring Road)
            if e.get("outdated"):
                delta[i] -= OUTDATED_PENALTY
            p_services = trust.topics(e["key"]) & trust.SERVICES
            if (q_services - {"learner"}) - p_services:
                delta[i] -= SERVICE_PENALTY  # the question asks about renewal / retest... and this passage is not
            if p_services - q_services - {"learner"}:
                delta[i] -= SERVICE_PENALTY  # a renewal / international passage for a plain "fee" question
            if q_nums & trust.numbers(e["answer"]):
                delta[i] += NUMBER_BOOST  # "950 rupay ka hai?" -> passages that state 950
        raw_top = [int(i) for i in np.argsort(-scores)[:3] if scores[i] >= self.threshold]  # before adjustments
        ranking = ranking + delta
        scores = np.clip(scores + delta, 0.0, 1.0)
        order = [int(i) for i in np.argsort(-ranking) if np.isfinite(ranking[i])][:6]
        for i in sorted(blocked, key=lambda i: -scores[i])[:2]:
            e = self.entries[i]
            out["warnings"].append(f"Ignored {e.get('pid')} ({e.get('title')}): {e.get('unsafe')}. Never pay an agent or an unofficial website; apply only on dlims.punjab.gov.pk.")
        if not order:
            return self.refuse(out)
        best_id = order[0]
        best = float(scores[best_id])
        out.update(confidence=round(self.calibrated(best), 4), similarity=round(best, 4),
                   corrections=self.index.prepare(clean)[2])
        if best < self.threshold:
            near_miss = best >= UNSURE_FROM * self.threshold
            out["near_miss"] = near_miss
            out["alternatives"] = [self.describe(i, float(scores[i])) for i in order[:3] if scores[i] >= self.threshold / 2] if near_miss else []
            return self.refuse(out)
        # Sources that disagree: close in score, both state numbers, and the numbers differ.
        group = [i for i in order[1:4] if scores[i] >= max(self.threshold, best - CONFLICT_GAP) and self.disagree(best_id, i)]
        chosen = best_id
        if group:
            chosen = max([best_id] + group, key=lambda i: self.authority(i, asked_places))
            others = [i for i in [best_id] + group if i != chosen]
            ce = self.entries[chosen]
            out["conflict"] = {"chosen": ce.get("pid"), "others": [self.entries[i].get("pid") for i in others]}
            out["warnings"].append(
                "Sources disagree: " + ", ".join(f"{self.entries[i].get('pid')} ({self.entries[i].get('date')})" for i in others)
                + (" says" if len(others) == 1 else " say") + f" something different. Showing {ce.get('pid')}, the "
                + ("newest official source" if ce.get("official") else "newest current source")
                + ". Please confirm on DLIMS or at your licence centre.")
        e = self.entries[chosen]
        for i in raw_top:
            r = self.entries[i]
            if i != chosen and r.get("region") and not r.get("unsafe") and i not in group + [best_id]:
                out["warnings"].append(f"Not used: {r.get('pid')} ({r['region']}) is about another place, not Punjab-wide rules.")
                break
        if e.get("region"):
            out["warnings"].append(f"This passage applies only to a specific place ({e['region']}), not to all of Punjab.")
        if e.get("outdated"):
            out["warnings"].append("This passage is marked as OLD / outdated. Check the current fee on DLIMS.")
        source = self.describe(chosen, float(scores[chosen]))
        source.pop("answer")
        shown = [chosen] + [i for i in order if i != chosen]
        out.update(
            answer=e["answer"],  # verbatim from license_kb.csv
            kind="dataset",
            source=source,
            alternatives=[self.describe(i, float(scores[i])) for i in shown[1:4]],
            keywords=self.index.explain(clean, chosen),
            highlights=self.index.highlight_terms(clean, e["answer"]),
            best_sentence=self.index.best_sentence(clean, chosen),
            ranked=[self.entries[i].get("pid") for i in shown[:5]],
        )
        return out

    def disagree(self, a: int, b: int) -> bool:
        """Same topic (vehicle + service), both state numbers, and the numbers differ."""
        ea, eb = self.entries[a], self.entries[b]
        ta, tb = trust.topics(ea["key"]), trust.topics(eb["key"])
        na, nb = trust.numbers(ea["answer"]), trust.numbers(eb["answer"])
        if not (ta and tb and na and nb and na != nb):
            return False
        va, vb = ta & trust.VEHICLES, tb & trust.VEHICLES
        # Same service (renewal / duplicate / international / learner), same vehicle - or one is a
        # general table that covers the other's vehicle ("age for every category" L03 vs "HTV age" L04).
        same_vehicle = va == vb or (len(va) >= 3 and vb <= va) or (len(vb) >= 3 and va <= vb)
        return (ta & trust.SERVICES) == (tb & trust.SERVICES) and same_vehicle and (ta <= tb or tb <= ta)

    def authority(self, i: int, asked_places: set[str] = frozenset()) -> tuple:
        """Preference when sources disagree: current > old, Punjab-wide > one place,
        official (.gov.pk) > news/blog, then the newest date."""
        e = self.entries[i]
        # A one-place rule is the RIGHT answer when the user asked about that place (Ring Road, Murree).
        local_ok = not e.get("region") or any(p in normalize(e["key"]) for p in asked_places)
        return (not e.get("outdated"), local_ok, bool(e.get("official")), str(e.get("date") or ""))

    def retrieve(self, message: str) -> dict:
        ranking, scores = self.index.scores(message)  # order by `ranking`, judge by `scores` (0..1)
        # Several questions can share one answer: keep the best question per answer.
        picks, seen = [], set()
        for i in np.argsort(-ranking)[:30]:
            answer = self.entries[i]["answer"]
            if answer not in seen:
                seen.add(answer)
                picks.append((int(i), float(scores[i])))
            if len(picks) == 4:
                break
        best_id, best = picks[0]
        # Suggest only near-misses: a "Did you mean" at 3% similarity is noise.
        floor = self.threshold / 2
        alternatives = [self.describe(i, s) for i, s in picks[1:] if s >= floor]
        # The threshold decision uses the raw score; the user sees the calibrated confidence.
        out = {**empty(), "confidence": round(self.calibrated(best), 4), "similarity": round(best, 4),
               "alternatives": alternatives, "retriever": self.index.active_mode}
        out["corrections"] = self.index.prepare(message)[2]  # e.g. {"grd": "grade"}, shown in the UI
        out["intent"] = self.intent(message)
        if best < self.threshold:
            # Below the threshold we refuse instead of guessing (OWASP LLM09: misinformation).
            near_miss = best >= UNSURE_FROM * self.threshold
            text = UNSURE.format(q=self.describe(best_id, best)["question"]) if near_miss else FALLBACK
            out.update(answer=text, kind="fallback", fallback=True, intent=None, near_miss=near_miss)
            # Near-misses are still useful as "Did you mean...?" suggestions.
            near = [self.describe(best_id, best)] if best >= floor else []
            out["alternatives"] = near + alternatives[:2]
            return out
        # Two different answers almost tied: ask instead of picking one (tested: when this
        # happens, the right answer is one of the two options; wrong answers went down).
        if len(picks) > 1 and best - picks[1][1] < self.margin and not self.neighbours(best_id, picks[1][0]):
            out.update(answer=CLARIFY, kind="fallback", fallback=True, near_miss=True, ambiguous=True, intent=None)
            out["alternatives"] = [self.describe(i, s) for i, s in picks[:2]]
            return out
        entry = self.entries[best_id]
        source = self.describe(best_id, best)
        source.pop("answer")
        source["label"] = entry["label"] or None
        out.update(
            answer=entry["answer"],  # verbatim from the dataset
            kind="dataset",
            source=source,
            keywords=self.index.explain(message, best_id),
            highlights=self.index.highlight_terms(message, entry["answer"]),
            best_sentence=self.index.best_sentence(message, best_id),
        )
        return out

    def classify(self, message: str) -> dict:
        proba = self.classifier.predict_proba([message])[0]
        classes = self.classifier.classes_
        order = np.argsort(-proba)
        label, conf = str(classes[order[0]]), float(proba[order[0]])
        out = {**empty(), "confidence": round(conf, 4), "kind": "classification"}
        out["alternatives"] = [
            {"id": -1, "question": str(classes[i]), "answer": f"Label: {classes[i]}", "score": round(float(proba[i]), 4)}
            for i in order[1:3]
        ]
        out["keywords"] = explain_classifier(self.classifier, message, label)
        out["intent"] = {"label": label, "confidence": round(conf, 4)}
        if conf < self.threshold:
            out.update(answer=f"Not sure. My best guess is \"{label}\", but confidence is low.", fallback=True, kind="fallback")
        else:
            out["answer"] = f"Label: {label}"
            out["source"] = {"id": -1, "question": "classifier", "label": label}
        return out

    def intent(self, message: str) -> dict | None:
        """In QA mode with labels, also report which topic the classifier thinks this is."""
        if self.classifier is None:
            return None
        proba = self.classifier.predict_proba([message])[0]
        i = int(np.argmax(proba))
        return {"label": str(self.classifier.classes_[i]), "confidence": round(float(proba[i]), 4)}


def empty() -> dict:
    return {
        "answer": "",
        "confidence": 0.0,
        "fallback": False,
        "kind": "dataset",
        "source": None,
        "alternatives": [],
        "keywords": [],
        "intent": None,
        "corrections": {},
        "near_miss": False,
        "similarity": None,
        "ambiguous": False,
        "highlights": [],
        "best_sentence": None,
        "retriever": None,
        "warnings": [],
        "conflict": None,
    }


def preview(text: str, limit: int = 160) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"
