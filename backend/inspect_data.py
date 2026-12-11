"""First look at a new dataset, and a suggested dataset.yaml.

    make inspect FILE=data/whatever.csv

Prints rows, columns, sample values, empty/duplicate counts, and guesses the mode
and column names. It only reads the file; you still decide what goes in dataset.yaml.
"""

import sys
from pathlib import Path

from app.chunker import DOC_SUFFIXES, chunk_blocks, read_blocks
from app.loader import DatasetError, read_table
from app.text import normalize

QUESTION_HINTS = ("question", "query", "questions", "pattern", "patterns", "input", "prompt", "utterance", "user", "q")
ANSWER_HINTS = ("answer", "answers", "response", "responses", "reply", "output", "a", "solution")
TEXT_HINTS = ("text", "message", "review", "comment", "sentence", "content", "tweet", "body", "description", "ticket")
LABEL_HINTS = ("label", "labels", "intent", "tag", "category", "class", "topic", "sentiment", "type", "target")


def pick(columns: list[str], hints: tuple[str, ...], exclude: set[str]) -> str | None:
    for hint in hints:
        for col in columns:
            name = col.lower().replace("_", " ").replace("-", " ").strip()
            if col not in exclude and (name == hint or hint in name.split()):
                return col
    return None


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: inspect_data.py <file>")
        return 1
    path = Path(sys.argv[1])
    if not path.exists():
        print(f"not found: {path}")
        return 1
    rel = path.resolve().relative_to(Path(__file__).resolve().parent.parent) if path.resolve().is_relative_to(Path(__file__).resolve().parent.parent) else path

    if path.is_dir() or path.suffix.lower() in DOC_SUFFIXES:
        files = sorted(p for p in path.rglob("*") if p.suffix.lower() in DOC_SUFFIXES) if path.is_dir() else [path]
        total = 0
        for f in files:
            blocks = read_blocks(f)
            chunks = chunk_blocks(blocks, f.name, 220, 0.2)
            words = sum(len(b.text.split()) for b in blocks if not b.heading)
            pages = {b.page for b in blocks if b.page}
            total += len(chunks)
            print(f"\n{f.name}: {len(pages) or '-'} pages, ~{words:,} words, {sum(b.heading for b in blocks)} headings -> {len(chunks)} passages")
            for b in [b for b in blocks if b.heading][:6]:
                print(f"   heading: {b.text[:70]}")
            if words < 50 * max(1, len(pages)):
                print("   WARNING: very little text. Scanned PDF without a text layer? (no OCR here)")
        print(f"\nSuggested dataset.yaml ({total} passages in total):\n")
        print(f"mode: docs\nfile: {rel}\nthreshold: 0.3\nretriever: hybrid\nchunk_size: 220\nchunk_overlap: 0.2\n"
              "embedding_model: sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2\neval_file: null   # write 10-15 real questions: question,expected\n")
        return 0

    try:
        df = read_table(path)
    except DatasetError as e:
        print(f"ERROR: {e}")
        return 2
    cols = list(df.columns)
    print(f"\nTable: {len(df)} rows x {len(cols)} columns")
    print(f"\n{'column':28} {'empty':>6} {'unique':>7} {'avg words':>10}  example")
    stats = {}
    for c in cols:
        s = df[c].dropna().astype(str).str.strip()
        s = s[s != ""]
        words = s.map(lambda t: len(t.split())).mean() if len(s) else 0
        stats[c] = (len(df) - len(s), s.nunique(), words)
        example = (s.iloc[0] if len(s) else "")[:60].replace("\n", " ")
        print(f"{c[:28]:28} {stats[c][0]:>6} {stats[c][1]:>7} {words:>10.1f}  {example}")

    # Guess the roles from names first, then from shape (short + few unique values = label).
    used: set[str] = set()
    q = pick(cols, QUESTION_HINTS, used)
    used |= {q} if q else set()
    a = pick(cols, ANSWER_HINTS, used)
    used |= {a} if a else set()
    label = pick(cols, LABEL_HINTS, used)
    if not label:
        candidates = [c for c in cols if c not in used and 2 <= stats[c][1] <= max(30, len(df) // 5) and stats[c][2] <= 4]
        label = min(candidates, key=lambda c: stats[c][1]) if candidates else None
    text = None
    if not (q and a):
        text = pick(cols, TEXT_HINTS, {label} if label else set()) or (
            max((c for c in cols if c != label), key=lambda c: stats[c][2], default=None)
        )

    if label:
        counts = df[label].astype(str).value_counts()
        print(f"\nLabel column '{label}': {len(counts)} classes, smallest {counts.min()}, largest {counts.max()}")
        print("   " + ", ".join(f"{k}={v}" for k, v in counts.head(12).items()) + (" ..." if len(counts) > 12 else ""))
        if counts.min() < 2:
            print("   WARNING: some classes have 1 row: they cannot be in both train and test.")

    key = q or text
    if key:
        norm = df[key].dropna().astype(str).map(normalize)
        print(f"\nDuplicates in '{key}' after normalising: {int(norm.duplicated().sum())}")
    if q and a:
        per_answer = df.groupby(a)[q].count()
        print(f"Answers with 2+ question wordings: {(per_answer >= 2).sum()} of {len(per_answer)}"
              + ("  (good: held-out paraphrase testing and make tune will work)" if (per_answer >= 2).any()
                 else "  (one wording each: held-out test not possible, rely on typo tests)"))

    print("\nSuggested dataset.yaml (check the column guesses!):\n")
    if q and a:
        print(f"mode: qa\nfile: {rel}\nquestion_col: {q}\nanswer_col: {a}\nlabel_col: {label or 'null'}\nthreshold: 0.3")
    elif text and label:
        print(f"mode: classify\nfile: {rel}\ntext_col: {text}\nlabel_col: {label}\nthreshold: 0.35")
    else:
        print(f"# Could not tell. Columns: {cols}\nmode: qa\nfile: {rel}\nquestion_col: ???\nanswer_col: ???")
    print()
    return 0


if __name__ == "__main__":
    sys.exit(main())
