"""Generates the fake sample datasets in data/samples/ (fictional university, fictional data)."""
import csv, json, random
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "data" / "samples"
OUT.mkdir(parents=True, exist_ok=True)

# (category, answer, [question wordings]) -- several wordings per answer give us held-out paraphrases.
FAQ = [
("admissions", "Admissions for the Fall semester open on 1 June and close on 15 August. Apply online through the admissions portal.",
 ["When do admissions open?", "What is the admission deadline?", "admission kab start hoti hai", "Last date to apply for fall semester?"]),
("admissions", "You need at least 60% marks in intermediate (FSc, ICS or A-levels) and must pass the university entry test.",
 ["What is the eligibility criteria for admission?", "Minimum marks required for admission?", "admission ke liye kitne marks chahiye", "Am I eligible with 55% in FSc?"]),
("admissions", "The entry test has 100 MCQs: 40 maths, 30 English, 30 analytical reasoning. No negative marking.",
 ["What is the pattern of the entry test?", "How many questions are in the entry test?", "entry test mein kya aata hai", "Is there negative marking in the test?"]),
("admissions", "Bring your CNIC or B-form, matric and intermediate certificates, 4 passport photos and the paid fee challan.",
 ["Which documents are required for admission?", "What papers do I need to submit?", "admission ke liye documents konse chahiye"]),
("fees", "Tuition is Rs. 95,000 per semester for BS programs and Rs. 120,000 per semester for MS programs.",
 ["What is the fee per semester?", "How much is the tuition fee?", "fee kitni hai", "BS ki fees kya hai", "What does the MS program cost?"]),
("fees", "Fees can be paid in two installments: 60% before classes start and 40% before mid-term exams.",
 ["Can I pay the fee in installments?", "Is there an installment plan for fees?", "fees qiston mein de sakte hain"]),
("fees", "A late fee fine of Rs. 500 per day is charged after the due date, up to a maximum of Rs. 10,000.",
 ["What is the fine for late fee payment?", "What happens if I pay my fees late?", "late fee ka jurmana kitna hai"]),
("fees", "Fees are refunded 100% before classes start, 50% in the first two weeks, and not after that.",
 ["What is the fee refund policy?", "Will I get my money back if I leave?", "fees wapis milti hai kya"]),
("scholarships", "Merit scholarships cover 25% to 100% of tuition for students with a CGPA of 3.5 or above.",
 ["Are there merit scholarships?", "How can I get a scholarship based on CGPA?", "merit scholarship kaise milti hai", "What GPA do I need for a scholarship?"]),
("scholarships", "Need-based financial aid is available. Submit the financial aid form with your family income proof before week 3.",
 ["Is there need based financial aid?", "I cannot afford the fees, is there any help?", "financial aid ke liye kaise apply karein"]),
("hostel", "Separate boys and girls hostels are on campus. A shared room costs Rs. 18,000 per month including meals.",
 ["Is hostel available?", "What are the hostel charges?", "hostel ki fees kitni hai", "Does the university have accommodation for girls?"]),
("hostel", "Hostel gates close at 10 pm for boys and 8 pm for girls. Late entry needs the warden's permission.",
 ["What is the hostel timing?", "When do hostel gates close?", "hostel kitne baje band hota hai"]),
("hostel", "Apply for the hostel through the student portal after paying your first semester fee. Rooms are allotted on merit and distance.",
 ["How do I apply for a hostel room?", "hostel ke liye apply kaise karna hai", "What is the process for hostel allotment?"]),
("transport", "University buses run on 12 routes across the city. The transport card costs Rs. 25,000 per semester.",
 ["Is there a university bus service?", "How much does the transport card cost?", "bus ki sahulat hai kya", "What are the transport charges?"]),
("transport", "Bus routes and timings are posted on the transport office notice board and the student portal.",
 ["Where can I see the bus routes?", "What are the bus timings?", "bus ka route kahan milega"]),
("library", "The library is open 8 am to 10 pm on weekdays and 10 am to 6 pm on Saturdays. It is closed on Sundays.",
 ["What are the library timings?", "When is the library open?", "library kitne baje khulti hai", "Is the library open on Sunday?"]),
("library", "Students can borrow up to 3 books for 14 days. The late return fine is Rs. 20 per book per day.",
 ["How many books can I borrow?", "What is the fine for returning a book late?", "library se kitni books le sakte hain"]),
("exams", "Mid-term exams are in week 8 and final exams are in weeks 17 and 18 of each semester.",
 ["When are the mid term exams?", "When do final exams start?", "exams kab hain", "What is the exam schedule?"]),
("exams", "You need 75% attendance to sit the final exam. Below that you get an SA (short attendance) grade.",
 ["What is the minimum attendance requirement?", "Can I sit the exam with low attendance?", "kitni attendance zaroori hai", "What happens if my attendance is below 75%?"]),
("exams", "The grading scale is A (85+), B+ (80-84), B (75-79), C+ (70-74), C (65-69), D (50-64), F (below 50).",
 ["What is the grading criteria?", "How are grades calculated?", "grading system kya hai", "What marks are needed for an A grade?"]),
("exams", "Apply for re-checking within 7 days of the result through the exam office. The fee is Rs. 1,000 per course.",
 ["How can I apply for paper rechecking?", "Can I challenge my exam result?", "paper recheck kaise karwana hai"]),
("exams", "If you miss an exam for a medical reason, submit a medical certificate within 3 days to request a makeup exam.",
 ["I was sick and missed my exam, what can I do?", "Is there a makeup exam?", "exam miss ho gaya to kya karun"]),
("academics", "A course can be dropped until week 10 from the student portal. A W grade appears on the transcript.",
 ["How do I drop a course?", "What is the last date to withdraw from a course?", "course drop kaise karte hain"]),
("academics", "BS programs need 130 to 136 credit hours over 8 semesters. The maximum load is 21 credit hours a semester.",
 ["How many credit hours are in a BS degree?", "What is the maximum credit hour load?", "kitne credit hours lene hote hain"]),
("academics", "Students with a CGPA below 2.0 are put on probation. Two probations in a row lead to dismissal.",
 ["What is academic probation?", "What happens if my CGPA is below 2?", "probation kya hoti hai"]),
("academics", "Summer semester is offered in July for repeat and improvement courses only, with up to 2 courses per student.",
 ["Is there a summer semester?", "Can I improve my grade in summer?", "summer semester hota hai kya"]),
("it", "Campus WiFi is called CIT-Student. Log in with your registration number and portal password.",
 ["How do I connect to the campus wifi?", "What is the wifi password?", "wifi kaise chalayen", "internet access on campus?"]),
("it", "Reset your portal password with the Forgot Password link, or visit the IT help desk in Block C, room 12.",
 ["I forgot my portal password", "How do I reset my LMS password?", "password bhool gaya hun", "Where is the IT help desk?"]),
("it", "Every student gets a university email. It is created within 2 weeks of admission and shown on the portal.",
 ["Do students get a university email?", "How do I get my student email account?", "university email kaise milegi"]),
("campus", "Societies include the Computing Society, Debating Society, Sports Club and Cyber Security Club. Join during society week in September.",
 ["What clubs and societies are there?", "How can I join the cyber security club?", "societies kaunsi hain", "Are there any sports clubs?"]),
("campus", "The cafeteria is in Block A and is open from 8 am to 8 pm. A second food court is next to the library.",
 ["Where is the cafeteria?", "Where can I get food on campus?", "canteen kahan hai"]),
("campus", "Internship placement is supported by the Career Office. A 6 to 8 week internship is required after semester 6.",
 ["Is an internship compulsory?", "Does the university help with internships?", "internship zaroori hai kya", "How does the career office help?"]),
("contact", "Call the help line at 042-111-248-248 or visit the Student Facilitation Centre in Block A, 9 am to 5 pm.",
 ["How can I contact the university?", "What is the helpline number?", "university ka number kya hai", "Where is the student facilitation centre?"]),
]

rows = [(q, a, c) for c, a, qs in FAQ for q in qs]
# A few dirty rows on purpose, so the cleaning step has something to do.
rows += [("When do admissions open?", FAQ[0][1], "admissions"),       # exact duplicate
         ("   ", "empty question", "misc"),                            # empty
         ("Who is the admission officer? Email ali.khan@cit.edu.pk", "Mr. Ali Khan, call 0300-1234567, CNIC 35202-1234567-1.", "contact")]  # PII
with open(OUT / "qa_university.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(["question", "answer", "category"]); w.writerows(rows)

# ---- intents.json: the classic chatbot format ----
intents = {"intents": [
  {"tag": t, "patterns": qs, "responses": [a]} for t, a, qs in
  [(f"{c}_{i}", a, qs) for i, (c, a, qs) in enumerate(FAQ[:12])]
]}
(OUT / "intents.json").write_text(json.dumps(intents, indent=2))

# ---- classify: support tickets -> department ----
rng = random.Random(7)
T = {
 "billing": ["I was charged twice for my {x}", "refund for my {x} has not arrived", "why is my {x} bill so high",
             "payment failed but money was deducted for {x}", "meri {x} ki payment double cut gayi", "invoice for {x} is wrong",
             "cancel my {x} subscription and refund me", "extra charges on my {x} statement"],
 "technical": ["the {x} app keeps crashing", "{x} is not loading on my phone", "error 500 when I open {x}",
               "{x} is very slow today", "{x} kaam nahi kar raha", "cannot upload files to {x}", "{x} shows a blank white screen",
               "bug in {x} after the latest update"],
 "account": ["I cannot log in to my {x} account", "reset my {x} password please", "my {x} account got locked",
             "how do I change the email on my {x} account", "{x} account hack ho gaya hai", "delete my {x} account",
             "two factor code for {x} is not coming", "update my phone number on {x}"],
 "delivery": ["my {x} order has not arrived yet", "where is my {x} parcel", "{x} delivered to the wrong address",
              "the {x} package came damaged", "{x} ka order abhi tak nahi aaya", "track my {x} shipment",
              "courier did not deliver my {x}", "{x} delivery is late by a week"],
 "feedback": ["I love the new {x} design", "great service on my {x}, thank you", "please add dark mode to {x}",
              "suggestion: make {x} faster to use", "{x} bohat acha hai", "your {x} support team was very helpful",
              "it would be nice if {x} had a search option", "the new {x} feature is really useful"],
}
X = ["premium plan", "mobile", "laptop", "order", "card", "app", "internet package", "headphones", "website", "subscription"]
def typo(s):
    if rng.random() < 0.25 and len(s) > 6:
        i = rng.randrange(1, len(s) - 2); s = s[:i] + s[i + 1] + s[i] + s[i + 2:]
    return s
tickets = sorted({(typo(tpl.format(x=rng.choice(X))), lab) for lab, tpls in T.items() for tpl in tpls for _ in range(6)})
with open(OUT / "classify_tickets.csv", "w", newline="", encoding="utf-8") as f:
    w = csv.writer(f); w.writerow(["text", "label"]); w.writerows(tickets)
print(f"qa rows {len(rows)}, intents {len(intents['intents'])}, tickets {len(tickets)}")
