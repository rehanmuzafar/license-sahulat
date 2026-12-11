# Viva notes: OFFCON AI Assistant

One line: **a search chatbot, not an LLM. For every question it finds the right passage in the provided dataset and returns it verbatim, with its source. Hybrid search: TF-IDF + BM25 (built from scratch) fused with a pretrained sentence-embedding model run locally. Nothing is generated.**

Organiser ruling (final): pretrained embedding models from Hugging Face are allowed **only for searching the dataset**; any generative model (LLM, even small/local) and any hosted AI API are not.

---

## 1. Pipeline (what happens to the data)

```
dataset.yaml -> loader -> clean / chunk (150-300 words, 20% overlap, heading/paragraph boundaries, file/page/section)
             -> lexical index (TF-IDF word+char, BM25)  +  semantic index (sentence embeddings, per passage AND per sentence)
             -> evaluate (Recall@1/@3, MRR: lexical vs semantic vs hybrid) -> save (JSON/npz/npy + SHA256 manifest)

question -> smalltalk? -> spelling fixes -> lexical scores + semantic scores -> fusion -> best passage
         -> score < threshold ? "Not found in the provided data" : passage verbatim + file/page/section + highlights + top-3
```

**Cleaning:** lowercase, punctuation stripped (Unicode-aware), repeated letters squeezed, empty rows/duplicates dropped, PII (emails, Pakistani phones, CNIC) scrubbed with regex. The phone regex matches real phone formats only: a looser one ate tables of numbers in PDFs (we caught that on a real manual).

**Chunking (docs mode, `app/chunker.py`):** passages of ~220 words (150-300). A heading starts a new passage (short sections are merged, the source shows both headings); paragraphs are kept whole; long paragraphs split on sentence boundaries; consecutive passages share ~20% (whole sentences), so an answer that straddles a boundary is still inside one passage. Every passage keeps file, page, section, chunk id: that's the source chip.

## 2. TF-IDF

Turns text into a vector of numbers, one dimension per term.

- **TF** (term frequency): how often the term is in this entry. We use `sublinear_tf` → `1 + log(tf)`, so a word repeated 5× doesn't count 5×.
- **IDF** (inverse document frequency): `log((1 + N) / (1 + df)) + 1`, where N = entries and df = entries containing the term. A word in every entry ("the", "what") gets a low weight; a rare word ("hostel", "probation") gets a high one.
- **weight = TF × IDF**, then each vector is **L2-normalised** (length 1).

We use **two** vectorisers:
| | Word (1,2)-grams | Char_wb (3,5)-grams |
|---|---|---|
| Example terms | `hostel`, `hostel fee` | `hos`, `ost`, `oste`, `hoste` |
| Good at | meaning, word order in pairs | **typos** (`admision`), **Roman Urdu spellings** (`kya`/`kia`), word variants (`fee`/`fees`) |

`char_wb` = character n-grams only *inside* word boundaries (padded with spaces), so grams don't span two words.

## 3. Cosine similarity

`cos(a, b) = a·b / (|a| |b|)`: the angle between two vectors. 1 = same direction (same terms in the same proportions), 0 = nothing in common. Length doesn't matter, so a short question can match a long one.

Because TF-IDF rows are already L2-normalised, **cosine = plain dot product** (`linear_kernel` in the code). That's why it's fast: one sparse matrix multiply against all rows.

**Our score** (`app/engine.py`, `Retriever.scores`):
```
sim(q, x)  = 0.5 · cos_word(q, x) + 0.5 · cos_char(q, x)
score      = 0.5 · sim(q, stored question) + 0.5 · sim(q, stored answer)
```
Weights add to 1, so the score stays in 0..1 and can be compared with a fixed threshold.

*Why match the answer too?* A user asking "hostel charges?" shares words with the **answer** ("a shared room costs Rs. 18,000 … hostel") even if no stored question says "charges". Measured with `make tune`: on held-out paraphrases top-1 went from **36–42% → 61%**, top-3 **73% → 82%**.

*BM25* (a TF-IDF variant with length normalisation and term saturation) is implemented as an option (`bm25_weight`) but did not help on our data, so it's 0.

### 3b. Misspellings and Roman Urdu (`app/spelling.py`, `stem()` in `app/text.py`)

Problem found in testing: `grd kiasy calkulate huta hyn?` (= "grade kaise calculate hota hain") scored 0.086 and the bot said "I don't know", although char n-grams already ranked the right question first. **None of the 5 words was in the vocabulary**, so the word cosine was 0.

Fixes, all learned from the dataset itself (no dictionary, no model):
1. **Spelling correction** for unknown words, against the dataset's own vocabulary:
   - *consonant skeleton* (Soundex-like key: first letter + consonants): `grd`/`grade` → `grd`, `hyn`/`hain` → `hn`, `huta`/`hota` → `ht`. Roman Urdu spelling mostly varies in vowels. Ties → most frequent word; lengths within 2 letters (so `car` ≠ `career`).
   - *abbreviation*: typed letters appear in order inside a known word with the same first letter: `admsn` → `admission`, `docs` → `documents`. Not for plain prefixes (`make` ≠ `makeup`). The known word may not be *shorter* than the typed one (`poem` ≠ `pm`).
   - otherwise edit similarity (`difflib`, ratio ≥ 0.8, words ≥ 5 letters): `calkulate` → `calculated`.
   - Word TF-IDF gets the corrected word **instead of** the typo; char TF-IDF gets **both** spellings. The UI shows the fixes ("Read as: admsn → admission").
2. **Plural stemming** in the word vectoriser (`grades` → `grade`, `fees` → `fee`), same rule on both sides.
3. **Near-miss confirmation**: if the score is just under the threshold (≥ 75% of it), the bot doesn't answer (that would be guessing) but asks *"Did you mean: How are grades calculated?"* with a tap-to-ask chip.

**Ablation (we measured every idea; kept only what helped):**

| Change | Heavy-misspelling top-1 | Held-out top-1 | Off-topic refused | Kept? |
|---|---|---|---|---|
| baseline | 89.7% | 60.6% | 100% | |
| + spelling correction | **99.2%** | 60.6% | 100% | ✅ |
| + plural stemming | 97–98% | 60.6% (top-3 ↑ on intents 75→83%) | 100% at 0.30 | ✅ |
| + abbreviations (`admsn`, `docs`) | 99.2% | 60.6% | 96% → **100%** after banning prefixes (`make→makeup`) | ✅ |
| typo replaced (not added) at word level | 99.2% | 60.6% | 100%; answered right 91.9 → 92.2% | ✅ |
| score = max(question, blend) | 93% | **24%** ✗ | 100% | ❌ |
| down-weight word cosine when words unknown | 91% | 60.6% | 96% ✗ | ❌ |

## 3c. Semantic search: sentence embeddings (pretrained, local)

A sentence-transformer (MiniLM) maps a text to a 384-number vector so texts with similar **meaning** land close together, even with no words in common ("hostel charges" ~ "cost of a room"). Similarity = cosine of the vectors (vectors are unit length, so it's a dot product). We pre-compute the vectors of every passage at index time; a query costs one encode (~15 ms on CPU) + one matrix product.

- `all-MiniLM-L6-v2` (English, 6 layers, fast) and `paraphrase-multilingual-MiniLM-L12-v2` (50+ languages): the multilingual one maps **Urdu script** onto English (measured similarity 0.95 for "لائبریری کب کھلتی ہے" vs "When is the library open?"). Roman Urdu is weak in both models (~0.3), which is exactly where the lexical side helps.
- **Docs: sentence-level scoring.** A 200-word passage often covers several topics and one vector blurs them, so every sentence is embedded too and a passage scores as well as its best sentence. Measured on a 125-passage PDF: Recall@1 78% → 94%; the best sentence is underlined in the answer.
- The speller's fixes are fed to the embedder ("grd kiasy calkulate" means nothing to it; "grade kaise calculated" does).
- Not "training": the model is used as-is, only to encode the dataset and the query. No fine-tuning, no generation.

## 3d. Hybrid fusion

- **Weighted:** score = (1 − α)·lexical + α·semantic, both in 0..1, so one threshold works. α from `make index` (alpha sweep).
- **RRF (Reciprocal Rank Fusion):** rank by Σ 1/(60 + rank) over both lists; robust when the two score scales differ. The weighted score is still used for the threshold.
- **Why hybrid:** lexical wins on exact words, codes, names, numbers, typos, Roman Urdu; semantic wins on paraphrases and Urdu script. Measured (university FAQ sample, same questions):

| Retriever | R@1 all | R@1 misspelled | R@1 held-out paraphrases | MRR |
|---|---|---|---|---|
| Lexical | 94.4% | **98.3%** | 60.6% | 0.961 |
| Semantic | 88.4% | 84.6% | 81.8% | 0.921 |
| **Hybrid** | **95.1%** | 94.9% | **81.8%** | **0.970** |

- **α is judged on paraphrased questions** (hand-written eval file, or held-out wordings): copied text fragments always favour lexical and would push α to 0. If the model can't load, the index falls back to lexical and keeps working.

## 4. Threshold ("I don't know")

If the best score < `threshold`, we reply "Not found in the provided data" instead of guessing (OWASP LLM09, misinformation). How we chose it: `train.py` sweeps thresholds 0.05–0.80 and, for each, measures
- % of real (held-out / typo'd) questions answered **correctly**
- % of **off-topic** questions (`data/ood_questions.txt`) correctly refused
and recommends the threshold with the best average of the two (balanced accuracy). The in-domain set includes typo'd, heavily misspelled and held-out questions. On the sample: **0.30 → 92.2% right, 1.0% wrong, 100% off-topic refused.** Between 0.75×threshold and the threshold the bot asks "Did you mean…?" instead of refusing outright.

### 4b. Confidence = calibrated similarity

A raw cosine similarity of 0.38 is a *good* match, but "Confidence 38%" makes a correct answer look unsure. So the confidence shown is **calibrated**: an `IsotonicRegression` (scikit-learn) learned from our test questions maps similarity → *share of test answers at that similarity that were right* (off-topic questions count as wrong). Isotonic = the best non-decreasing step function: a higher similarity can never mean a lower chance of being right. On the sample: sim 0.2 → 10%, **0.3 (our threshold) → 85%**, 0.4+ → ~100%, shown capped at **99%** because it's an estimate from a few hundred questions, not a guarantee. The raw similarity is still shown next to it ("sim 0.38"), and the threshold decision uses the raw similarity.

Line for the judges: *"We only answer when at least ~85% of similar answers were right in our tests; below that the bot asks 'Did you mean…?' or says it doesn't know."*

### 4c. Near-ties: ask, don't pick

"fees kitni hy university ki?" scored hostel fees 0.31 and tuition 0.29: a coin flip. If the best two *different* answers are within `ambiguity_margin` (0.03), the bot shows both and asks the user to choose. Measured: wrong answers 1.6% → 1.0% (university), 2.8% → 2.1% (intents), off-topic answered 8% → 0% (intents), and when it asks, the right answer was one of the two options 100% of the time.

## 5. Classifier (classify mode, or intent labels in QA mode)

**Logistic regression** on the same word + char TF-IDF features (`FeatureUnion`).
- Learns one weight per (feature, class). Score for a class = Σ weight × feature value. **Softmax** turns scores into probabilities, and we show the top one as confidence.
- `class_weight="balanced"`: errors on small classes cost more, so big classes don't drown them.
- `alpha` = L2 regularisation (= 1/C): penalises large weights → less overfitting.
- **Linear SVM** (`LinearSVC`) is trained on the same split as a comparison baseline. SVM finds the max-margin hyperplane; it doesn't give probabilities natively, which is why the deployed model is LR.

Explanation for a prediction = for each word: tf-idf value × the class's coefficient. The biggest positive contributions are "why".

## 6. Evaluation

**Retrieval metrics (what /lab shows):**
- **Recall@k**: share of test questions whose right passage/answer is in the top k (k = 1: answered right first; k = 3: inside what the user sees with "Did you mean").
- **MRR (Mean Reciprocal Rank)**: average of 1/rank of the right answer (1, 0.5, 0.33, …; 0 if not in the top 20). One number that rewards ranking the right answer high.
- Test questions: typo'd and heavily misspelled copies, held-out wordings hidden from the search, garbled sentence fragments (docs), and an optional hand-written `eval_file` (question, expected text): the fairest test, write 10-15 on the day.


**Why not just test on the training questions?** A retriever always finds the exact question it stored: 100%, proves nothing. So:

| Test | What it measures | Sample result |
|---|---|---|
| **Noisy copies**: each question with a dropped word and a typo (swap/drop/double a letter) | robustness to real typing | top-1 100%, top-3 100% |
| **Held-out paraphrases**: answers with 2+ wordings; ~20% of wordings removed from the index, then asked | generalisation to new phrasing | top-1 60.6%, top-3 81.8% |
| **Heavy misspelling**: vowels dropped (grade → grd) on most words + a typo | SMS / Roman Urdu typing | top-1 99.2%, top-3 100% |
| **Off-topic** questions | refusal | 100% refused at 0.30 |

**Classifier:** **stratified 80/20 split** (`train_test_split(stratify=labels)`): each class keeps the same proportion in train and test, important when classes are small or unbalanced. Fixed `random_state` = reproducible.

- **Accuracy** = correct / total. Misleading on unbalanced data (95% "no" → always saying "no" = 95%).
- **Precision** (per class) = of the rows we *predicted* as X, how many were X. "When it says X, can I trust it?"
- **Recall** = of the rows that *are* X, how many we found. "Does it miss X?"
- **F1** = 2PR/(P+R), harmonic mean: high only if both are high.
- **Macro** average = mean over classes, every class counts equally (fair to small classes).
- **Confusion matrix**: rows = true label, columns = predicted. Diagonal = correct; off-diagonal shows *which* classes get mixed up.
- **k-fold cross-validation** on the training part: train k times on k−1 folds, test on the remaining one. Mean ± std tells if the score is stable or one lucky split.
- **Top-1 / top-3**: is the right answer first / anywhere in the first three (our "Did you mean" shows the next ones).

After measuring, the **final model is refit on all rows** (the split was only for measuring).

## 7. Is this "AI"? Why no LLM?

Yes: it's information retrieval + machine learning. TF-IDF/BM25 learn the vocabulary and term weights from the dataset; the embedding model is a neural network used as a feature extractor; a classifier and an isotonic calibrator are trained on the data. What it does **not** do is generate text, so it cannot hallucinate: every answer is a passage from the dataset, shown with its source. The organisers banned generative models; we also think it's the right design for "answer from these documents": explainable, offline, free to run, auditable.

## 8. Security (OWASP Top 10 for LLM Applications 2025)

"We chose a retrieval design, so entire LLM attack classes disappear; the rest we closed at the infrastructure level."

| Risk | Applies? | Mitigation |
|---|---|---|
| LLM01 Prompt injection | No | nothing interprets instructions; input capped at 500 chars |
| LLM02 Sensitive info | Yes | PII scrubbed before training; messages never logged; history only in the browser |
| LLM03 Supply chain | Yes | pinned deps (`make audit`: 0 known vulns; CPU torch comes from the PyTorch index, which pip-audit can't check), **embedding models pinned to an exact HF revision, safetensors only (no pickle), SHA256-checked, loaded offline, no remote code**; index saved **without pickle** + SHA256 manifest; classifier joblib hash-checked |
| LLM04 Poisoning | Yes | training only via CLI (no upload/retrain endpoint), never on user chats, dataset hash in metrics |
| LLM05 Output handling | Yes | bot text via `textContent`; build fails if `innerHTML` appears (`scripts/no-innerhtml.mjs`); strict CSP |
| LLM06 Excessive agency | No | read-only, no tools; container non-root, read-only FS, `cap_drop: ALL` |
| LLM07 System prompt leak | No | no prompt; docs/debug/stack traces off |
| LLM08 Vector & embedding weaknesses | **Yes** (real embeddings now) | vectors stay server-side, never returned by the API; index built only from the provided dataset, never from user messages (no vector poisoning); one dataset per index |
| LLM09 Misinformation | Yes | threshold fallback; confidence + source + alternatives shown |
| LLM10 Unbounded consumption | Yes | nginx `limit_req` 15 r/s per IP (burst 40, sized for a shared university NAT), `client_max_body_size 10k`, timeouts, container CPU/mem/PID limits |

Demo-able attacks: `<img src=x onerror=alert(1)>` in chat → shown as text. 501-char message → 422 with a generic message. `/docs`, `/openapi.json` → 404. Flood `/api/chat` → 429. Edit one byte of `model.joblib` → API refuses to start (`make test` has a test for this).

## 8b. "If I ask the same question 100 times, does it burn your compute?"

Yes, a little, and it's handled at three layers:
1. **It's cheap to begin with:** one answer = one sparse matrix product ≈ **4.6 ms of CPU** (~218 answers/s per core). No GPU, no per-token bill.
2. **Repeats are cached:** the model is deterministic, so `functools.lru_cache` (2,048 entries, least-recently-used evicted) answers a repeated question from memory. Measured: 100 identical questions = computed **once** (~10 ms) + 99 cache hits (~0.1 µs each). (Each of the 2 uvicorn workers has its own cache, so live it is computed at most twice.) The cache empties on deploy, so it can never serve an answer from an old model. It lives in RAM only, never on disk or in logs.
3. **Floods are cut off:** 100 *different* questions bypass the cache, so nginx rate-limits per IP (15 r/s, burst 40 → 429), the input is capped at 500 chars, and the container is capped at 1 CPU / 512 MB, so even a determined attacker cannot starve OFFCON on the same server. Tested live: 100 parallel requests → 47 served, 53 × 429, API CPU stayed under 1%.

## 9. Deployment (live at https://chatbot.offensiveconditions.org)

```
internet → router :443 → OFFCON edge nginx (TLS, Let's Encrypt)
         → offcon-chatbot-web (unprivileged nginx: CSP/HSTS headers, rate limit, static React build)
         → offcon-chatbot-api (uvicorn + FastAPI, 2 workers)
```
- **No host ports.** `web` joins OFFCON's Docker network only so the edge can reach it. `api` is on an **internal-only** network: no internet, unreachable from OFFCON's other services (we tested: outbound call → "Network is unreachable"). That's network segmentation: if the API were compromised, it can't call out or move sideways.
- Containers: non-root (uid 10001 / 101), read-only root filesystem, `cap_drop: ALL`, no-new-privileges, memory/CPU/PID limits.
- Rate limit uses the **real visitor IP** passed by the edge (`X-Real-IP`), 15 r/s burst 40, because a whole university hall shares one NAT IP.
- Shares the server with OFFCON production, so the blast radius was kept small: OFFCON's edge got one server block (backup → `nginx -t` → zero-downtime reload, auto-rollback on failure), and its upstream is resolved per request so OFFCON keeps running even if the chatbot is down.
- `make deploy`: tests → build → ship over SSH (private network) → **force-recreate** containers (a bind mount otherwise keeps serving the old files and the old model) → health check that the running model hash equals the one just trained. Retrain to live: ~1 minute.

Verified from the internet: http → 301 https; all security headers present even on 404/403; 20 KB body → 413; 501 chars → 422; DELETE → 403; `/api/docs` → 404; `/.env`, `/.git` → 403; 60 parallel requests → burst served, rest 429.
