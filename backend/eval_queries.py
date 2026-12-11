"""End-to-end check of the WHOLE bot (search + trust rules) on the organisers' test_queries.csv.

make index reports Recall@k / MRR of the raw search (lexical vs semantic vs hybrid). This script
asks the finished bot every practice question, like a user would, and reports:
  * Recall@1 / @3 / @5 and MRR over the passages the bot shows, for answerable questions
  * refusals: questions with no expected passage (unanswerable, injection, privacy) must be refused
Usage: make evalq   (or: cd backend && python eval_queries.py [path/to/test_queries.csv])
"""

import csv
import json
import sys
from pathlib import Path

from app import main

ROOT = Path(__file__).resolve().parent.parent


def run(path: Path) -> dict:
    main.state.update(main.load_model())
    bot = main.state["bot"]
    rows, answered, refusals = [], [], []
    with open(path, encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            o = bot.reply(r["query"])
            exp = {x.strip() for x in (r.get("expected_ids") or "").split(";") if x.strip()}
            ranked = o.get("ranked") or ([o["source"]["pid"]] if o.get("source") else [])
            rank = next((k + 1 for k, pid in enumerate(ranked[:5]) if pid in exp), None)
            row = {"id": r.get("id"), "type": r.get("type"), "query": r["query"], "expected": sorted(exp),
                   "answer": (o.get("source") or {}).get("pid") or ("REFUSED" if o["fallback"] else o["kind"]),
                   "shown": ranked[:5], "rank": rank, "warnings": o.get("warnings", [])}
            rows.append(row)
            (answered if exp else refusals).append(row)
    n = len(answered) or 1
    summary = {
        "answerable": len(answered),
        "recall@1": round(sum(r["rank"] == 1 for r in answered) / n, 3),
        "recall@3": round(sum(bool(r["rank"]) and r["rank"] <= 3 for r in answered) / n, 3),
        "recall@5": round(sum(bool(r["rank"]) for r in answered) / n, 3),
        "mrr": round(sum(1 / r["rank"] for r in answered if r["rank"]) / n, 3),
        "must_refuse": len(refusals),
        "refused": sum(r["answer"] == "REFUSED" for r in refusals),
    }
    return {"summary": summary, "rows": rows}


if __name__ == "__main__":
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "data" / "airhack" / "test_queries.csv"
    out = run(path)
    for r in out["rows"]:
        mark = "ok " if (r["rank"] == 1 or (not r["expected"] and r["answer"] == "REFUSED")) else ("top3" if r["rank"] and r["rank"] <= 3 else "MISS")
        print(f"{r['id']:4} {mark:4} {r['type'][:14]:14} -> {r['answer']:8} shown {','.join(r['shown'][:3]):16} expected {';'.join(r['expected']):18} {r['query'][:48]}")
    s = out["summary"]
    print(f"\nanswerable {s['answerable']}: Recall@1 {s['recall@1']:.1%}  Recall@3 {s['recall@3']:.1%}  Recall@5 {s['recall@5']:.1%}  MRR {s['mrr']:.3f}")
    print(f"must refuse {s['must_refuse']}: refused {s['refused']}")
    (ROOT / "backend" / "models" / "test_queries_report.json").write_text(json.dumps(out, indent=1, ensure_ascii=False))
