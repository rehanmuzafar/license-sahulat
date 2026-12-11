"""Split documents into passages of ~150-300 words, with metadata for the source chip.

Rules, in order of priority:
  1. A heading starts a new passage, unless the current one is still short (under half the
     target): then short sections are merged, and the source shows both headings.
  2. Paragraphs are kept whole while the passage is under `size` words.
  3. A paragraph longer than the limit is split on sentence boundaries.
  4. Consecutive passages of the same section share ~`overlap` of their words (whole
     sentences), so an answer that straddles a boundary is still found in one passage.
Every passage keeps: file, page (PDFs), section heading and a chunk id.
"""

import re
from dataclasses import dataclass, field
from pathlib import Path

from app.text import SPACES, split_sentences

DOC_SUFFIXES = (".pdf", ".txt", ".md")
MD_HEADING = re.compile(r"^#{1,6}\s+(.+?)\s*#*$")
DOT_LEADERS = re.compile(r"(?:\s?\.){4,}\s*\d*")  # "Introduction . . . . . 6" in tables of contents
NUMBERED_HEADING = re.compile(r"^(\d+(\.\d+)*\.?|[IVX]+\.|[A-Z]\.)\s+\S")


@dataclass
class Block:
    text: str
    page: int | None
    heading: bool = False


@dataclass
class Passage:
    text: str
    file: str
    page: int | None
    page_end: int | None
    section: str  # one heading, or "A · B" when short sections were merged
    words: int
    sentences: list[str] = field(default_factory=list)


def looks_like_heading(line: str) -> bool:
    """Short line, no sentence-ending punctuation, and title-like (markdown #, numbered,
    ALL CAPS or Title Case). Used for PDFs and plain text, where headings carry no markup."""
    words = line.split()
    if not words or len(words) > 10 or line[-1] in ".!?,;:" or len(line) > 90:
        return False
    if NUMBERED_HEADING.match(line) or line.isupper():
        return True
    capitalised = sum(w[0].isupper() for w in words if w[0].isalpha())
    return capitalised >= max(1, int(0.6 * len(words)))


def read_blocks(path: Path) -> list[Block]:
    """Paragraphs and headings, with their PDF page number."""
    if path.suffix.lower() == ".pdf":
        from pypdf import PdfReader  # only docs mode needs it

        pages = [(i + 1, page.extract_text() or "") for i, page in enumerate(PdfReader(path).pages)]
    else:
        pages = [(None, path.read_text(encoding="utf-8", errors="replace"))]

    blocks: list[Block] = []
    for page_no, text in pages:
        para: list[str] = []

        def flush() -> None:
            if para:
                blocks.append(Block(SPACES.sub(" ", " ".join(para)).strip(), page_no))
                para.clear()

        for raw in text.splitlines():
            line = DOT_LEADERS.sub(" ", raw).strip()
            md = MD_HEADING.match(line)
            if not line:
                flush()
            elif md or (looks_like_heading(line) and not para):
                flush()
                blocks.append(Block((md.group(1) if md else line).strip(), page_no, heading=True))
            else:
                para.append(line)
                # PDFs often drop blank lines: end the paragraph at a line that ends a sentence
                # and is clearly shorter than a full line of text.
                if page_no is not None and line[-1] in ".!?" and len(line) < 60:
                    flush()
        flush()
    return blocks


def chunk_blocks(blocks: list[Block], file: str, size: int = 220, overlap: float = 0.2) -> list[Passage]:
    passages: list[Passage] = []
    section = ""
    current: list[tuple[str, int | None, str]] = []  # (sentence, page, section)

    def words(items: list) -> int:
        return sum(len(s.split()) for s, _, _ in items)

    def emit(carry: bool) -> None:
        nonlocal current
        if not current:
            return
        pages = [p for _, p, _ in current if p is not None]
        sections = list(dict.fromkeys(sec for _, _, sec in current if sec))
        sents = [s for s, _, _ in current]
        passages.append(Passage(" ".join(sents), file, pages[0] if pages else None, pages[-1] if pages else None,
                                " · ".join(sections), words(current), sents))
        if not carry:
            current = []
            return
        # Carry the last ~overlap*size words (whole sentences) into the next passage.
        keep: list = []
        while current and words(keep) < overlap * size:
            keep.insert(0, current.pop())
        current = keep if len(keep) < len(sents) else []

    for block in blocks:
        if block.heading:
            # New section: close the passage only if it is already a reasonable size;
            # short sections are merged with the next one instead of becoming stubs.
            if words(current) >= 0.5 * size:
                emit(carry=False)
            section = block.text
            continue
        for sentence in split_sentences(block.text) or [block.text]:
            current.append((sentence, block.page, section))
            if words(current) >= size:
                emit(carry=True)
        # Paragraph boundary: close the passage if it is already a good size.
        if words(current) >= 0.75 * size:
            emit(carry=True)
    if current:
        if passages and words(current) < 0.25 * size and passages[-1].section.endswith(current[-1][2]):
            last = passages[-1]  # a tiny tail joins the previous passage of the same section
            last.text += " " + " ".join(s for s, _, _ in current)
            last.words += words(current)
        else:
            emit(carry=False)
    return [p for p in passages if p.text.strip()]


def chunk_paths(paths: list[Path], root: Path, size: int, overlap: float) -> list[Passage]:
    out: list[Passage] = []
    for path in paths:
        out += chunk_blocks(read_blocks(path), str(path.relative_to(root)) if path.is_relative_to(root) else path.name, size, overlap)
    return out
