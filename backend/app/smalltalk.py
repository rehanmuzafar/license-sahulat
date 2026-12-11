"""Hand-written replies for greetings, thanks, goodbyes, "who are you" and "what is OFFCON".

Plain rules (regular expressions), no model. These questions are never in a hackathon
dataset, but they are the first thing a judge types: without this, "tum kon ho" hits the
"I don't know" fallback and the bot looks broken. Asked in Roman Urdu or Urdu script,
the reply comes back in the same language.

Only short messages qualify (at most 8 words), so "hi, what are the hostel fees?"
still goes to the retriever.
"""

import re

from app.text import normalize

# Roman Urdu spelling variants (people write the same word many ways).
YOU = r"(tum|tom|tumm|tu|ap|aap|app)"
WHO = r"(kon|kaun|koun|kone)"
BE = r"(ho|hu|hoo|hain|hai|hay|hy|hn|hein|he|h)"
WHAT = r"(kya|kia|kiya)"
LEAD = r"((acha|accha|achha|ok|okay|hi|hello|hey|bhai|yar|yaar|sir) )?"  # "acha tum kon ho"
TAIL = r"( (bhai|yar|yaar|bro|sir|ji|jee|dost|please|plz))?"  # "tum kon ho bhai"

EN_ID = (
    "I'm License Sahulat, a Punjab driving licence guide: a search chatbot, not an LLM. I find the right passage in the "
    "official licence records (word search plus a local embedding model) and show you its source. Nothing "
    "is generated, and I tell you when the answer isn't in the data."
)
UR_ID = (
    "Main License Sahulat hoon, Punjab driving licence guide: ek search chatbot, LLM nahi. Main official record mein se "
    "sahi passage dhoondta hoon (words aur meaning dono se) aur uska source dikhata hoon. Main "
    "kuch khud se nahi banata, aur jab jawab data mein na ho to saaf bata deta hoon."
)
EN_OFFCON = (
    "OFFCON (Offensive Conditions) is a hands-on cybersecurity platform at offensiveconditions.org, "
    "with CTF challenges and practice labs. I'm a hackathon project by the OFFCON team: for "
    "everything else I only answer from my dataset."
)
UR_OFFCON = (
    "OFFCON (Offensive Conditions) ek hands-on cybersecurity platform hai (offensiveconditions.org), "
    "jahan CTF challenges aur practice labs hain. Main OFFCON team ka hackathon project hoon, is "
    "liye baqi sawalon ke jawab sirf apne dataset se deta hoon."
)

RULES = [
    # --- Urdu script -------------------------------------------------------------------------
    ("identity", r"(آپ|تم|تو) کون (ہیں|ہو|ہے)", "میں لائسنس سہولت ہوں، پنجاب ڈرائیونگ لائسنس گائیڈ۔ میں سرکاری ریکارڈ سے صحیح حصہ ڈھونڈ کر اس کا حوالہ دکھاتا ہوں۔"),
    ("greeting", r"(السلام علیکم|اسلام علیکم|سلام)", "وعلیکم السلام! میں لائسنس سہولت ہوں، لائسنس کے بارے میں پوچھیے۔"),
    # --- Roman Urdu ----------------------------------------------------------------------------
    ("greeting", r"(assalam\w*|asalam\w*|salam|slam|aoa)( (o|u|ou) ?alaikum| alaikum| alykum)?( bhai| sir| ji)?",
     "Walaikum assalam! Main License Sahulat hoon, Punjab driving licence guide. Apna sawal poochiye."),
    # Urdu word order is free: "tum kon ho", "kon ho tum", "kaun hy tom", "tum ho kon", "kon ho".
    ("identity", rf"{LEAD}({YOU} {WHO} {BE}|{WHO} ({BE} )?{YOU}( {BE})?|{YOU} {BE} {WHO}|{WHO} {BE}|{YOU} {WHAT} {BE}"
                 rf"|(tumhara|tumhra|tera|apka|aapka|ap ka|aap ka) (naam|nam) {WHAT} {BE}"
                 rf"|{YOU} {WHAT} (kar|kr) (sakte|skte|sakty|skty|sakti|skti) {BE}){TAIL}", UR_ID),
    ("offcon", rf"{LEAD}(offcon|offensive conditions) ({WHAT} {BE}|{WHAT} (karta|krta|karti|krti) {BE}"
               rf"|(ke|ki|ky|k) (bare|baray|bary|bary) (me|mein|main|mai|men)( (batao|btao|bataen|btaen|bataiye))?){TAIL}", UR_OFFCON),
    ("howareyou", rf"{LEAD}({YOU} )?((kaise|kese|kesy|kaisay|kaisy|kesay) {BE}|{WHAT} (haal|hal) {BE}){TAIL}",
     "Main theek hoon, shukriya! Aap kya poochna chahte hain?"),
    ("thanks", rf"(shukriya|shukria|shukriyaa|jazak ?allah( khair)?|meherbani){TAIL}", "Koi baat nahi! Aur kuch poochna ho to batayein."),
    ("bye", rf"(allah hafiz|khuda hafiz|phir milte hain|chalo bye){TAIL}", "Allah Hafiz! Jab chahein wapas aa jayein."),
    # --- English -------------------------------------------------------------------------------
    ("greeting", r"(hi+|hello+|hey+|good (morning|afternoon|evening))( there| bot| bro)?",
     "Hello! I'm License Sahulat, your Punjab driving licence guide. Ask me about licences, fees, tests or documents."),
    ("identity", r"((who|what) are you|what is your name|whats your name|what can you do|introduce yourself"
                 r"|are you (a |an )?(bot|human|ai|robot|chatbot|chatgpt|llm))( exactly)?", EN_ID),
    ("offcon", r"((what|who) is offcon|what does offcon do|tell me about offcon|about offcon|what is offensive conditions)", EN_OFFCON),
    ("howareyou", r"(how are you|how r u|how are you doing)( today)?", "I'm good, thanks! What would you like to know?"),
    ("thanks", r"(thanks?( you)?|thank u|thx|ty)( a lot| so much| bro| bot)?", "You're welcome!"),
    ("bye", r"(bye+|good ?bye|see you|see ya|take care)", "Goodbye! Come back any time."),
]
COMPILED = [(name, re.compile(rf"^(?:{pattern})$"), reply) for name, pattern, reply in RULES]
MAX_WORDS = 8


def match(message: str) -> tuple[str, str] | None:
    text = normalize(message)
    if not text or len(text.split()) > MAX_WORDS:
        return None
    for name, pattern, reply in COMPILED:
        if pattern.match(text):
            return name, reply
    return None
