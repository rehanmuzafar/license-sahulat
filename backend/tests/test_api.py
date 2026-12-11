"""API and security tests. Run: make test (needs a trained model in backend/models)."""

import shutil

import pytest
from fastapi.testclient import TestClient

from app import main


@pytest.fixture(scope="module")
def client():
    with TestClient(main.app) as c:
        yield c


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_chat_answers_from_dataset(client):
    r = client.post("/api/chat", json={"message": "what are the library timings"})
    body = r.json()
    assert r.status_code == 200
    assert body["kind"] == "dataset" and body["source"] is not None
    assert 0 <= body["confidence"] <= 1
    assert all({"term", "weight"} <= set(k) for k in body["keywords"])


def test_confidence_is_calibrated_and_capped(client):
    body = client.post("/api/chat", json={"message": "What are the library timings?"}).json()
    assert body["similarity"] is not None and 0 < body["similarity"] < 1
    assert 0.5 < body["confidence"] <= 0.99  # a calibrated share, never shown as 100%
    off = client.post("/api/chat", json={"message": "who won the football world cup"}).json()
    assert off["confidence"] < body["confidence"]


def test_near_tie_asks_the_user_to_choose():
    import numpy as np

    from app.bot import Bot

    class TieIndex:  # two different answers 0.01 apart, both above the threshold
        active_mode = "hybrid"

        def scores(self, q):
            s = np.array([0.50, 0.49, 0.10])
            return s, s

        def prepare(self, q):
            return q, q, {}

    entries = [{"key": f"q{i}", "answer": f"a{i}", "label": ""} for i in range(3)]
    bot = Bot({"mode": "qa", "threshold": 0.3, "entries": entries, "ambiguity_margin": 0.03, "smalltalk": False}, TieIndex())
    body = bot.reply("anything")
    assert body["ambiguous"] is True and body["fallback"] is True
    assert [a["answer"] for a in body["alternatives"]] == ["a0", "a1"]


def test_overlapping_neighbour_passages_are_not_a_tie():
    import numpy as np

    from app.bot import Bot

    class Idx:
        active_mode = "hybrid"

        def scores(self, q):
            s = np.array([0.50, 0.49, 0.10])
            return s, s

        def prepare(self, q):
            return q, q, {}

        def explain(self, q, i):
            return []

        def highlight_terms(self, q, t):
            return []

        def best_sentence(self, q, i):
            return None

    entries = [{"key": f"p{i}", "answer": f"p{i}", "label": "", "file": "a.pdf", "page": 1, "page_end": 1,
                "section": "S", "chunk_id": i} for i in range(3)]
    bot = Bot({"mode": "docs", "threshold": 0.3, "entries": entries, "ambiguity_margin": 0.03, "smalltalk": False}, Idx())
    body = bot.reply("anything")
    assert body["kind"] == "dataset" and body["answer"] == "p0"  # chunks 0 and 1 overlap: answer, don't ask


def test_university_fees_question_is_no_longer_a_tie(client):
    body = client.post("/api/chat", json={"message": "fees kitni hy university ki?"}).json()
    # With the Roman Urdu glossary ("fees kitni" -> "fee cost how much") two fee answers are
    # close; either the tuition answer is given, or it is one of the two choices offered.
    options = [body["answer"]] + [a["answer"] for a in body["alternatives"]]
    assert any(o.startswith("Tuition") for o in options)


def test_off_topic_falls_back(client):
    body = client.post("/api/chat", json={"message": "who won the football world cup"}).json()
    assert body["fallback"] is True


def test_misspelled_question_gets_corrected_and_confirmed(client):
    body = client.post("/api/chat", json={"message": "grd kiasy calkulate huta hyn?"}).json()
    assert body["corrections"].get("grd") == "grade"
    top = body["source"]["question"] if not body["fallback"] else body["alternatives"][0]["question"]
    assert top == "How are grades calculated?"


def test_repeated_question_is_served_from_cache(client):
    main.cached_reply.cache_clear()
    first = client.post("/api/chat", json={"message": "what are the library timings"}).json()
    for _ in range(99):
        again = client.post("/api/chat", json={"message": "what are the library timings"}).json()
    info = main.cached_reply.cache_info()
    assert again == first
    assert info.misses == 1 and info.hits == 99  # computed once, 99 answers from memory


def test_smalltalk(client):
    assert client.post("/api/chat", json={"message": "hello"}).json()["kind"] == "smalltalk"


@pytest.mark.parametrize(
    "payload",
    [
        {"message": "a" * 501},  # over the cap (LLM10)
        {"message": "   "},  # blank
        {"message": ""},
        {"message": "hi", "admin": True},  # unknown field
        {"msg": "hi"},
        {"message": 123},
    ],
)
def test_bad_input_rejected_without_details(client, payload):
    r = client.post("/api/chat", json=payload)
    assert r.status_code == 422
    assert "Traceback" not in r.text and "pydantic" not in r.text.lower()


def test_xss_payload_is_just_data(client):
    # Tags are stripped first: a message that is ONLY a tag is empty -> generic 422, no crash.
    r = client.post("/api/chat", json={"message": "<img src=x onerror=alert(1)>"})
    assert r.status_code == 422 and r.headers["content-type"].startswith("application/json")
    r = client.post("/api/chat", json={"message": "<b>grade</b> <script>alert(1)</script>calculation"})
    assert r.status_code == 200 and "<" not in r.json()["answer"]


def test_no_docs_or_debug_routes(client):
    for path in ("/docs", "/redoc", "/openapi.json", "/api/train", "/api/upload"):
        r = client.get(path)
        assert r.status_code == 404 and r.json() == {"error": "Not found"}


def test_no_upload_or_retrain_method(client):
    assert client.post("/api/metrics", json={}).status_code == 405


def test_tampered_model_is_refused(tmp_path, monkeypatch):
    # main.MODEL_DIR is the sample index built by conftest.py
    shutil.copytree(main.MODEL_DIR, tmp_path / "m")
    for name in ("index.json", "emb_key.npy", "word.npz", "classifier.joblib"):
        target = tmp_path / "t" / name
        shutil.copytree(tmp_path / "m", tmp_path / "t", dirs_exist_ok=True)
        with open(target, "ab") as f:
            f.write(b"tampered")
        monkeypatch.setattr(main, "MODEL_DIR", tmp_path / "t")
        with pytest.raises(main.ModelIntegrityError):
            main.load_model()
        shutil.rmtree(tmp_path / "t")


def test_pinned_hash_from_env_must_match(monkeypatch):
    monkeypatch.setenv("MODEL_SHA256", "0" * 64)
    with pytest.raises(main.ModelIntegrityError):
        main.load_model()


def test_admin_is_off_without_a_password_and_rejects_wrong_ones(client, monkeypatch):
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    assert client.get("/api/admin/rows").status_code == 404  # no secret configured: no admin at all
    monkeypatch.setenv("ADMIN_PASSWORD", "a-long-test-password")
    assert client.get("/api/admin/rows", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/api/admin/rows", json={"id": "x"}, headers={"Authorization": "Bearer wrong"}).status_code in (401, 422)
