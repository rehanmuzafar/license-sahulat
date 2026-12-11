import pytest

from app import smalltalk


@pytest.mark.parametrize(
    "text,kind",
    [
        ("tum kon hu?", "identity"),
        ("tum kaun ho", "identity"),
        ("ap kon hain", "identity"),
        ("aap kaun hain?", "identity"),
        ("acha tum kon ho bhai", "identity"),
        ("tumhara naam kya hai", "identity"),
        ("kaun hy tom", "identity"),
        ("kon hu tum", "identity"),
        ("tum ho kon", "identity"),
        ("kon ho?", "identity"),
        ("tum kya kar sakte ho", "identity"),
        ("who are you?", "identity"),
        ("what is your name", "identity"),
        ("are you chatgpt?", "identity"),
        ("آپ کون ہیں؟", "identity"),
        ("what is offcon", "offcon"),
        ("What is OFFCON?", "offcon"),
        ("offcon kya hai", "offcon"),
        ("offcon kia hy", "offcon"),
        ("offcon ke bare mein batao", "offcon"),
        ("tell me about offcon", "offcon"),
        ("assalam o alaikum", "greeting"),
        ("aoa", "greeting"),
        ("hellooo", "greeting"),
        ("السلام علیکم", "greeting"),
        ("kaise ho", "howareyou"),
        ("kya haal hai yaar", "howareyou"),
        ("how are you", "howareyou"),
        ("shukriya bhai", "thanks"),
        ("thanks a lot", "thanks"),
        ("allah hafiz", "bye"),
    ],
)
def test_matches(text, kind):
    hit = smalltalk.match(text)
    assert hit is not None and hit[0] == kind


def test_roman_urdu_question_gets_roman_urdu_reply():
    assert smalltalk.match("tum kon ho")[1].startswith("Main License Sahulat")
    assert smalltalk.match("who are you")[1].startswith("I'm License Sahulat")


@pytest.mark.parametrize(
    "text",
    [
        "what is the fee per semester",
        "hostel ki fees kitni hai",
        "who is the admission officer",
        "what are the library timings",
        "hi, what are the hostel fees and the bus timings for the new students",
        "kon sa course drop karun",
        "",
    ],
)
def test_real_questions_go_to_the_model(text):
    assert smalltalk.match(text) is None
