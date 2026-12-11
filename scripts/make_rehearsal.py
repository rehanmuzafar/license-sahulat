"""A dataset we have never trained on, in a different shape, to rehearse hackathon day:
fictional bank support FAQ, Excel file, unfamiliar column names, some dirty rows."""
from pathlib import Path
import pandas as pd

OUT = Path(__file__).resolve().parent.parent / "data" / "rehearsal"
OUT.mkdir(parents=True, exist_ok=True)
FAQ = [
("cards", "To block a lost card, open the app > Cards > Block card, or call 111-000-111 any time. A new card is posted in 5 working days.",
 ["My card is lost, how do I block it?", "card gum ho gaya kya karun", "How can I freeze my debit card?"]),
("cards", "Your debit card PIN can be changed at any of our ATMs or in the app under Cards > Change PIN.",
 ["How do I change my ATM PIN?", "pin kaise change karein", "Can I reset my card PIN in the app?"]),
("cards", "Debit cards have a daily ATM withdrawal limit of Rs. 50,000. You can lower it in the app.",
 ["What is the ATM withdrawal limit?", "ek din mein kitne paise nikal sakte hain", "Daily cash limit on my card?"]),
("accounts", "Open an account in the app with your CNIC and a selfie. It takes about 10 minutes and needs no branch visit.",
 ["How do I open a new account?", "account kholne ka tareeqa", "Can I open an account online?"]),
("accounts", "A current account has no minimum balance. A savings account needs Rs. 10,000 to earn profit.",
 ["Is there a minimum balance?", "minimum balance kitna rakhna hai", "Do I need to keep money in my account?"]),
("accounts", "Savings accounts earn 9.5% profit a year, paid monthly.",
 ["What is the profit rate on savings?", "savings par kitna profit milta hai", "Interest rate for savings account?"]),
("transfers", "Transfers to other banks via Raast are free and instant, 24/7.",
 ["Are bank transfers free?", "dusre bank mein paise bhejne ki fees", "How long does an interbank transfer take?"]),
("transfers", "The daily transfer limit is Rs. 500,000. Raise it in the app under Settings > Limits after verification.",
 ["What is the daily transfer limit?", "transfer limit kaise barhayen", "Can I send more than 5 lakh in a day?"]),
("transfers", "If a transfer failed but money was deducted, it is reversed automatically within 2 working days.",
 ["Money deducted but transfer failed", "paise cut gaye lekin transfer nahi hua", "My transaction is stuck, what now?"]),
("loans", "Personal loans go up to Rs. 2 million for salaried customers, repaid over 1 to 5 years.",
 ["Can I get a personal loan?", "loan kitna mil sakta hai", "What is the maximum loan amount?"]),
("loans", "You need 6 months of salary slips, your CNIC and a bank statement to apply for a loan.",
 ["What documents are needed for a loan?", "loan ke liye kya kagzat chahiye", "Loan application requirements?"]),
("security", "We never ask for your PIN, password or OTP by phone, SMS or email. Report such calls to 111-000-111.",
 ["Someone called asking for my OTP", "kya bank OTP mangta hai", "Is this call from the bank genuine?"]),
("security", "Turn on biometric login in the app under Settings > Security for faster and safer sign-in.",
 ["How do I enable fingerprint login?", "fingerprint se login kaise karein", "Can I use face ID in the app?"]),
("app", "If the app will not open, update it from the store, then clear its cache. Still stuck? Reinstall and log in again.",
 ["The app is not opening", "app nahi chal rahi", "App keeps crashing after update"]),
("app", "Download your monthly statement in the app under Accounts > Statements, as PDF.",
 ["How can I get my bank statement?", "statement kaise nikalein", "Where do I download account statements?"]),
("general", "Our helpline 111-000-111 is open 24/7. Branches are open 9 am to 5 pm, Monday to Friday.",
 ["What are your branch timings?", "helpline number kya hai", "Are branches open on Saturday?"]),
]
rows = [{"Customer Query": q, "Bot Response": a, "Intent Tag": t} for t, a, qs in FAQ for q in qs]
rows += [{"Customer Query": "", "Bot Response": "empty", "Intent Tag": "general"},
         {"Customer Query": "How do I open a new account?", "Bot Response": FAQ[3][1], "Intent Tag": "accounts"},
         {"Customer Query": "my number is 0321-7654321, call me", "Bot Response": "We will call you back.", "Intent Tag": "general"}]
pd.DataFrame(rows).to_excel(OUT / "bank_support.xlsx", index=False)
print(f"{len(rows)} rows -> {OUT / 'bank_support.xlsx'}")
