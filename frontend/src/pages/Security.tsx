type Applies = "No" | "Yes" | "Partly";

const RISKS: { id: string; name: string; applies: Applies; why: string; mitigation: string }[] = [
  {
    id: "LLM01",
    name: "Prompt Injection",
    applies: "No",
    why: "There is no generative model to take instructions. Queries are only compared with the dataset.",
    mitigation: "Answers come only from dataset rows. Input capped at 500 characters and validated by Pydantic.",
  },
  {
    id: "LLM02",
    name: "Sensitive Information Disclosure",
    applies: "Yes",
    why: "A dataset can contain personal data, and users may type it.",
    mitigation: "Emails, phone numbers and CNICs scrubbed with regex before training. Messages never logged. Chat history stays in your browser.",
  },
  {
    id: "LLM03",
    name: "Supply Chain",
    applies: "Yes",
    why: "Python and npm packages, the downloaded embedding models, and the saved index.",
    mitigation: "Every dependency pinned; pip-audit and npm audit. Embedding models pinned to an exact Hugging Face revision, safetensors only (no pickle weights), SHA256-checked before loading, loaded offline (local_files_only), no remote code. The index is saved without pickle and hash-checked.",
  },
  {
    id: "LLM04",
    name: "Data and Model Poisoning",
    applies: "Yes",
    why: "Whoever controls the training data controls the answers.",
    mitigation: "Training only from the CLI, never through the API. No training on user chats. Dataset hash recorded in metrics. Cleaning and deduplication.",
  },
  {
    id: "LLM05",
    name: "Improper Output Handling",
    applies: "Yes",
    why: "A dataset row could hold HTML or script.",
    mitigation: "Bot output written with textContent only. The build fails if innerHTML appears. Strict Content-Security-Policy.", // no-innerhtml: allow (plain text)
  },
  {
    id: "LLM06",
    name: "Excessive Agency",
    applies: "No",
    why: "The bot has no tools, plugins or write access.",
    mitigation: "Read-only API. Containers run as non-root users with read-only filesystems and all Linux capabilities dropped. The API has no internet access.",
  },
  {
    id: "LLM07",
    name: "System Prompt Leakage",
    applies: "No",
    why: "There is no system prompt.",
    mitigation: "Secrets stay in .env on the server. Debug, API docs and stack traces are all turned off.",
  },
  {
    id: "LLM08",
    name: "Vector and Embedding Weaknesses",
    applies: "Yes",
    why: "The bot searches real sentence embeddings of the dataset.",
    mitigation: "Vectors stay on the server and are never returned by the API. The index is built only from the provided dataset, never from user messages, so users cannot plant vectors. One dataset per index: no cross-tenant leakage.",
  },
  {
    id: "LLM09",
    name: "Misinformation",
    applies: "Yes",
    why: "Retrieval can pick the wrong passage when a question is unclear.",
    mitigation: "Below the threshold the bot answers “Not found in the provided data”. Every answer is a verbatim passage with its file, page and section, a calibrated confidence and alternatives; near-ties ask the user to choose.",
  },
  {
    id: "LLM10",
    name: "Unbounded Consumption",
    applies: "Yes",
    why: "Anyone on the internet can call the API.",
    mitigation: "Repeated questions answered from an in-memory cache (computed once). nginx rate limit per visitor IP (15 r/s, burst 40), 10 KB body limit, timeouts. 500-character input cap. Container CPU, memory and process limits.",
  },
];

/** What protects the live deployment, and what we saw when we attacked it from the internet. */
const INFRA: readonly { control: string; detail: string; verified: string }[] = [
  {
    control: "Request path",
    detail:
      "Internet → OFFCON edge nginx (TLS) → chatbot web container (nginx: headers, rate limit, static files) → API container. Each hop has one job.",
    verified: "Only the edge is reachable from outside",
  },
  {
    control: "Network isolation",
    detail:
      "No host ports at all. The web container joins OFFCON's Docker network only so the edge can reach it. The API sits on an internal-only network: no internet access, and OFFCON's other services cannot reach it.",
    verified: "Outbound call from the API container: “Network is unreachable”",
  },
  {
    control: "TLS",
    detail:
      "Let's Encrypt certificate for chatbot.offensiveconditions.org, renewal checked twice a day by cron. Plain HTTP is redirected to HTTPS.",
    verified: "http:// → 301 to https://, valid certificate",
  },
  {
    control: "Rate limiting",
    detail:
      "nginx limit_req on /api: 15 requests per second per visitor IP, burst 40. The real visitor IP comes from the edge (X-Real-IP). Sized for a university hall where everyone shares one NAT IP.",
    verified: "60 parallel requests: the burst is served, the rest get 429",
  },
  {
    control: "Request limits",
    detail:
      "10 KB body limit, 500-character messages, 10 s header/body timeouts, 15 s upstream timeout, GET and POST only.",
    verified: "20 KB body → 413, 501 characters → 422, DELETE → 403",
  },
  {
    control: "Answer cache",
    detail:
      "The model is deterministic, so the same question always gets the same answer. Repeats are served from a bounded in-memory LRU cache (2,048 entries) instead of being recomputed. Emptied on every deploy.",
    verified: "1 question asked 100 times: computed once (~10 ms), 99 answers from cache (~0.1 µs each)",
  },
  {
    control: "Security headers",
    detail:
      "Content-Security-Policy (everything from 'self' only, no inline scripts), HSTS, X-Content-Type-Options nosniff, X-Frame-Options DENY, Referrer-Policy no-referrer, Permissions-Policy, Cross-Origin-Opener-Policy.",
    verified: "Present on every response, including errors",
  },
  {
    control: "Containers",
    detail:
      "API runs as uid 10001, web as unprivileged nginx (uid 101). Read-only root filesystem, all Linux capabilities dropped, no-new-privileges, memory/CPU/process limits. Recreated on every deploy.",
    verified: "Checked with docker inspect on the server",
  },
  {
    control: "Index integrity",
    detail:
      "The index is saved without pickle (JSON, .npz, .npy). A manifest lists the SHA256 of every file; the manifest's own hash is pinned a second time in the container environment. The deploy script confirms the running index is the one just built.",
    verified: "One changed byte in any index file → API refuses to start (automated test)",
  },
  {
    control: "Embedding model",
    detail:
      "Two sentence-transformers models, downloaded once and pinned to an exact revision in models.lock.json. Only safetensors weights (plain tensors, cannot run code). Hash checked before loading, loaded with local_files_only and the Hub set offline. Used only to search the dataset; if it fails to load, the bot falls back to lexical search.",
    verified: "Tampered weights → refused; missing model → lexical fallback (automated tests)",
  },
  {
    control: "No information leaks",
    detail:
      "Generic error messages, no stack traces, no API docs, no server version. Dotfiles and source maps are blocked. User messages are never logged.",
    verified: "/api/docs → 404, /.env and /.git → 403",
  },
  {
    control: "Supply chain",
    detail:
      "Every Python and npm dependency pinned to an exact version. The build fails if innerHTML or another HTML sink appears in the code.", // no-innerhtml: allow (plain text)
    verified: "pip-audit and npm audit: 0 known vulnerabilities",
  },
  {
    control: "Blast radius",
    detail:
      "The chatbot runs beside OFFCON's production platform. OFFCON's edge got one server block (backed up, tested with nginx -t, rolled back automatically on failure). Its upstream is resolved per request, so OFFCON keeps running even if the chatbot is down.",
    verified: "OFFCON sites unaffected after go-live",
  },
];

const tone: Record<Applies, string> = {
  Yes: "border-signal/60 text-signal",
  Partly: "border-wire/60 text-wire",
  No: "border-rule text-fog",
};

export function Security() {
  return (
    <main className="mx-auto max-w-6xl space-y-6 px-3 pb-16 pt-20 sm:px-[4vw]">
      <header className="glass rounded-panel p-5">
        <p className="font-mono text-small text-signal">/security</p>
        <h1 className="font-display text-h2 font-extrabold font-stretch-expanded">OWASP Top 10 for LLM Applications (2025)</h1>
        <p className="mt-2 max-w-[75ch] text-fog">
          We chose a retrieval design, so whole classes of LLM attacks have nothing to target. The rest we closed at
          the infrastructure level.
        </p>
      </header>

      <section className="glass overflow-hidden rounded-panel">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-left text-small">
            <thead className="border-b border-rule text-fog">
              <tr>
                <th className="px-4 py-3 font-normal">Risk</th>
                <th className="px-4 py-3 font-normal">Applies?</th>
                <th className="px-4 py-3 font-normal">Why</th>
                <th className="px-4 py-3 font-normal">Mitigation</th>
              </tr>
            </thead>
            <tbody>
              {RISKS.map((r) => (
                <tr key={r.id} className="border-t border-rule align-top">
                  <td className="px-4 py-3">
                    <span className="font-mono text-fog">{r.id}</span>
                    <br />
                    <span className="text-body text-paper">{r.name}</span>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-block rounded-chip border px-2 py-0.5 font-semibold ${tone[r.applies]}`}>{r.applies}</span>
                  </td>
                  <td className="max-w-[28ch] px-4 py-3 text-paper/80">{r.why}</td>
                  <td className="px-4 py-3 text-paper/90">{r.mitigation}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="glass rounded-panel p-5">
        <h2 className="font-display text-h3 font-extrabold font-stretch-expanded">Infrastructure controls</h2>
        <p className="mt-1 max-w-[80ch] text-small text-fog">
          Live at chatbot.offensiveconditions.org. Each control lists what we observed when we tested the public site
          ourselves.
        </p>
        <dl className="mt-4 grid gap-x-8 gap-y-4 md:grid-cols-2">
          {INFRA.map((c) => (
            <div key={c.control} className="border-t border-rule pt-3">
              <dt className="text-small text-fog">{c.control}</dt>
              <dd className="text-paper/90">{c.detail}</dd>
              <dd className="mt-1.5 flex items-start gap-1.5 text-small text-paper/80">
                <span aria-hidden="true" className="text-ok">
                  ✓
                </span>
                <span>
                  <span className="text-ok">Verified:</span> {c.verified}
                </span>
              </dd>
            </div>
          ))}
        </dl>
      </section>
    </main>
  );
}
