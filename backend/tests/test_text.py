from app.chunker import Block, chunk_blocks
from app.spelling import Speller
from app.text import normalize, scrub_pii, stem


def test_normalize():
    assert normalize("  Hostel FEES??  kitni   hai!!! ") == "hostel fees kitni hai"
    assert normalize("helloooo") == "helloo"


def test_scrub_pii():
    text, n = scrub_pii("mail ali@x.pk, call 0300-1234567, CNIC 35202-1234567-1")
    assert n == 3
    assert "@" not in text and "0300" not in text and "35202" not in text


def test_number_tables_are_not_phone_numbers():
    for text in ("0 1 2 3 4 5 6 7", "1500 2000 2500 3000", "40 -30 -20 -10 0", "2024-2025", "2026-12-10", "Rs 95 000 120 000"):
        assert scrub_pii(text)[1] == 0, text


def test_phone_formats():
    for text in ("0300-1234567", "+92 300 1234567", "03001234567", "042-111-248-248", "+44 20 7946 0958"):
        assert scrub_pii(text)[1] == 1, text


def test_fees_are_not_mistaken_for_phone_numbers():
    text, n = scrub_pii("Tuition is Rs. 95,000 per semester, 120000 for MS")
    assert n == 0


def test_chunks_respect_size_overlap_and_sections():
    sentence = "This sentence has exactly eight words in it."
    blocks = [Block("Fees", 1, heading=True)] + [Block(" ".join([sentence] * 5), 1) for _ in range(12)]
    blocks += [Block("Hostel", 2, heading=True), Block(" ".join([sentence] * 20), 2)]
    chunks = chunk_blocks(blocks, "x.pdf", size=100, overlap=0.2)
    assert all(c.words <= 130 for c in chunks)
    fees = [c for c in chunks if c.section == "Fees"]
    assert len(fees) >= 4 and set(fees[0].sentences) & set(fees[1].sentences)  # overlap
    assert chunks[-1].section == "Hostel" and chunks[-1].page == 2  # metadata kept


def test_speller_fixes_vowel_dropping_and_typos():
    sp = Speller().fit(["how are grades calculated", "grade kaise hota hain", "hostel fees", "career office"])
    assert sp.correct("grd") == "grade"
    assert sp.correct("hyn") == "hain"
    assert sp.correct("hstl") == "hostel"
    assert sp.correct("calkulated") == "calculated"
    assert sp.correct("car") is None  # same skeleton as career, but too different in length
    assert sp.correct("grade") is None  # known words are left alone


def test_speller_abbreviations():
    sp = Speller().fit(["which documents are required for admission", "is there a makeup exam", "10 pm"])
    assert sp.correct("admsn") == "admission"
    assert sp.correct("docs") == "documents"
    assert sp.correct("make") is None  # a prefix is a different word
    sp2 = Speller().fit(["exam miss ho gaya to kya karun"])
    assert sp2.correct("kaun") is None  # one letter short: not a shorthand for karun
    assert sp.correct("poem") is None  # skeleton "pm", but the known word may not be shorter


def test_speller_prefers_same_word_with_ending():
    sp = Speller().fit(["app keeps crashing", "cash deposit"])
    assert sp.correct("crash") == "crashing"  # not "cash"


def test_stem_plural():
    assert [stem(w) for w in ("grades", "fees", "class", "bus", "is")] == ["grade", "fee", "class", "bus", "is"]
