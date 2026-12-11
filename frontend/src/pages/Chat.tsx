import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Highlighted, sourceLabel } from "../components/Highlighted";
import type { SourceMeta } from "../lib/api";
import { TypingText } from "../components/TypingText";
import { api, MAX_MESSAGE, type Reply } from "../lib/api";
import { clearHistory, loadHistory, saveHistory, type StoredMessage } from "../lib/storage";
import { playDenied } from "../ui/motion";

const newId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;

export function Chat() {
  const [messages, setMessages] = useState<StoredMessage[]>(loadHistory);
  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  // Only replies that arrive in this session type out; restored history appears at once.
  const [animating, setAnimating] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    api
      .suggestions()
      .then((r) => {
        setSuggestions(r.suggestions);
      })
      .catch(() => {
        setSuggestions([]);
      });
  }, []);

  useEffect(() => {
    saveHistory(messages);
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages]);

  async function ask(text: string): Promise<void> {
    const message = text.trim().slice(0, MAX_MESSAGE);
    if (!message || pending) return;
    setInput("");
    setPending(true);
    setMessages((m) => [...m, { id: newId(), role: "user", text: message, at: Date.now() }]);
    try {
      const reply = await api.chat(message);
      const id = newId();
      setAnimating((s) => new Set(s).add(id));
      setMessages((m) => [...m, { id, role: "bot", text: reply.answer, reply, at: Date.now() }]);
      // The skull shakes its head when the bot refuses to guess.
      if (reply.fallback) playDenied(true);
    } catch (e) {
      const text = e instanceof Error ? e.message : "Something went wrong.";
      setMessages((m) => [...m, { id: newId(), role: "bot", text, at: Date.now() }]);
    } finally {
      setPending(false);
      inputRef.current?.focus();
    }
  }

  function onSubmit(e: FormEvent): void {
    e.preventDefault();
    void ask(input);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    // Enter sends, Shift+Enter makes a new line.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void ask(input);
    }
  }

  function vote(id: string, v: "up" | "down"): void {
    // Feedback stays in this browser. We never retrain on user chats (data poisoning, LLM04).
    setMessages((m) =>
      m.map((x) => {
        if (x.id !== id) return x;
        const { vote: current, ...rest } = x;
        return current === v ? rest : { ...rest, vote: v }; // clicking the same thumb again removes the vote
      }),
    );
  }

  function clear(): void {
    clearHistory();
    setMessages([]);
  }

  const empty = messages.length === 0;

  return (
    <main className="flex h-dvh flex-col px-3 pb-3 pt-[4.5rem] sm:px-[4vw] sm:pb-6 sm:pt-20 lg:pr-[38vw]">
      <div className="glass flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel">
        <div className="flex items-center justify-between border-b border-rule px-4 py-3">
          <div>
            <h1 className="font-display font-extrabold tracking-wide font-stretch-expanded">License Sahulat</h1>
            <p className="text-small text-fog">Punjab driving licence guide. Answers only from the official records, with the source. Nothing generated.</p>
          </div>
          {!empty && (
            <button
              type="button"
              onClick={clear}
              className="rounded-chip border border-rule px-3 py-1.5 text-small text-fog transition-colors hover:border-paper hover:text-paper"
            >
              Clear chat
            </button>
          )}
        </div>

        <div ref={listRef} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5" aria-live="polite">
          {empty && (
            <div className="rise flex h-full flex-col items-start justify-center gap-3">
              <p className="font-display text-h3 font-extrabold font-stretch-expanded">Licence ke baare mein poochein.</p>
              <p className="max-w-[48ch] text-fog">
                English, اردو or Roman Urdu. I search the licence records two ways, by words (TF-IDF, BM25) and by
                meaning (multilingual embeddings), and answer with the passage, its ID and its link. If sources disagree I
                warn you; if nothing matches I say so instead of guessing.
              </p>
            </div>
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="rise flex justify-end">
                <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-panel border border-signal/40 bg-signal/15 px-4 py-2.5">
                  {m.text}
                </p>
              </div>
            ) : (
              <BotMessage
                key={m.id}
                message={m}
                animate={animating.has(m.id)}
                onTyped={() => {
                  setAnimating((s) => {
                    const n = new Set(s);
                    n.delete(m.id);
                    return n;
                  });
                }}
                onAsk={(q) => void ask(q)}
                onVote={(v) => {
                  vote(m.id, v);
                }}
              />
            ),
          )}
          {pending && (
            <p className="flex items-center gap-1.5 text-fog" aria-label="Thinking">
              <span className="h-2 w-2 animate-bounce rounded-dot bg-signal" />
              <span className="h-2 w-2 animate-bounce rounded-dot bg-signal [animation-delay:120ms]" />
              <span className="h-2 w-2 animate-bounce rounded-dot bg-signal [animation-delay:240ms]" />
            </p>
          )}
        </div>

        {suggestions.length > 0 && (
          <div className="flex gap-2 overflow-x-auto border-t border-rule px-4 py-2.5 [scrollbar-width:thin]">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                disabled={pending}
                onClick={() => void ask(s)}
                className="shrink-0 rounded-chip border border-rule bg-ink/50 px-3 py-1.5 text-small text-paper/90 transition-colors hover:border-signal hover:text-paper disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-rule p-3">
          <label htmlFor="msg" className="sr-only">
            Your question
          </label>
          <div className="relative flex-1">
            <textarea
              id="msg"
              ref={inputRef}
              rows={1}
              value={input}
              maxLength={MAX_MESSAGE}
              onChange={(e) => {
                setInput(e.target.value);
              }}
              onKeyDown={onKeyDown}
              placeholder="Type your question…"
              autoComplete="off"
              className="max-h-32 min-h-11 w-full resize-none rounded-chip border border-rule bg-ink/70 px-3 py-2.5 pr-16 text-paper placeholder:text-fog/70 focus:border-signal focus:outline-none"
            />
            <span className="pointer-events-none absolute bottom-2.5 right-3 font-mono text-small text-fog/70">
              {input.length}/{MAX_MESSAGE}
            </span>
          </div>
          <button
            type="submit"
            disabled={pending || !input.trim()}
            className="h-11 rounded-chip bg-signal px-5 font-semibold text-ink transition-colors hover:bg-paper disabled:opacity-40"
          >
            Send
          </button>
        </form>
      </div>
    </main>
  );
}

function BotMessage({
  message,
  animate,
  onTyped,
  onAsk,
  onVote,
}: {
  message: StoredMessage;
  animate: boolean;
  onTyped: () => void;
  onAsk: (q: string) => void;
  onVote: (v: "up" | "down") => void;
}) {
  const [typed, setTyped] = useState(!animate);
  const [copied, setCopied] = useState(false);
  const r: Reply | undefined = message.reply;

  function copy(): void {
    navigator.clipboard
      ?.writeText(message.text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => {
          setCopied(false);
        }, 1500);
      })
      .catch(() => {
        setCopied(false);
      });
  }

  return (
    <div className="rise flex flex-col items-start gap-2">
      <div
        dir="auto"
        className={`max-w-[92%] rounded-panel border px-4 py-3 ${r?.fallback ? "border-warn/50 bg-warn/10" : r ? "border-rule bg-ink/60" : "border-alarm/50 bg-alarm/10"}`}
      >
        {typed && r?.kind === "dataset" && (r.highlights?.length || r.best_sentence) ? (
          // After typing finishes, the same text is re-rendered with the query words marked.
          <Highlighted text={message.text} terms={r.highlights ?? []} sentence={r.best_sentence ?? null} />
        ) : (
          <TypingText
            text={message.text}
            animate={animate}
            onDone={() => {
              setTyped(true);
              onTyped();
            }}
          />
        )}

        {r && typed && (
          <div className="rise mt-3 space-y-3 border-t border-rule pt-3">
            {r.kind !== "smalltalk" && <Confidence value={r.confidence} low={r.fallback} similarity={r.similarity ?? null} />}

            <div className="flex flex-wrap gap-1.5 text-small">
              {r.kind === "smalltalk" && <Chip>Built-in small talk</Chip>}
              {r.fallback && (
                <Chip tone="warn">
                  {r.ambiguous ? "Two close matches: please choose" : r.near_miss ? "Not sure: please confirm" : "Not in my data"}
                </Chip>
              )}
              {r.corrections && Object.keys(r.corrections).length > 0 && (
                <Chip title="Spelling corrected using words from the dataset">
                  Read as:{" "}
                  {Object.entries(r.corrections)
                    .map(([typed, fixed]) => `${typed} → ${fixed}`)
                    .join(", ")}
                </Chip>
              )}
              {r.source && r.kind === "dataset" && r.source.pid && <SourceChip s={r.source} />}
              {r.source && r.kind === "dataset" && !r.source.pid && (
                <Chip title={r.source.question}>
                  {r.source.file
                    ? `Source: ${sourceLabel(r.source)}${r.source.chunk_id != null ? ` · passage #${r.source.chunk_id}` : ""}`
                    : `Source: entry #${r.source.id} · “${truncate(r.source.question, 48)}”`}
                </Chip>
              )}
              {r.retriever && r.kind === "dataset" && <Chip title="How the answer was found">{r.retriever} search</Chip>}
              {r.intent && (
                <Chip>
                  {r.kind === "classification" ? "Label" : "Topic"}: {r.intent.label} · {Math.round(r.intent.confidence * 100)}%
                </Chip>
              )}
            </div>

            {r.warnings && r.warnings.length > 0 && (
              <ul className="space-y-1.5">
                {r.warnings.map((w) => (
                  <li key={w} className="rounded-chip border border-warn/50 bg-warn/10 px-3 py-1.5 text-small text-warn">
                    ⚠ {w}
                  </li>
                ))}
              </ul>
            )}

            {r.source?.pid && r.alternatives.length > 0 && (
              <div>
                <p className="mb-1 text-small text-fog">Top sources (score):</p>
                <ol className="space-y-1 text-small">
                  {[{ ...r.source, score: r.similarity ?? 0 }, ...r.alternatives].slice(0, 3).map((a, n) => (
                    <li key={a.pid ?? n} className="flex flex-wrap items-center gap-1.5 text-paper/85">
                      <span className="font-mono text-fog">{n + 1}.</span>
                      <span className="font-mono">{a.pid}</span>
                      <span>{truncate(a.title ?? "", 56)}</span>
                      <span className="font-mono text-fog">{(a.score ?? 0).toFixed(2)}</span>
                      {a.date && <span className="text-fog">· {a.date}</span>}
                      {a.official && <span className="text-ok">· official</span>}
                      {a.region && <span className="text-warn">· other place</span>}
                      {a.outdated && <span className="text-warn">· old</span>}
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {r.keywords.length > 0 && (
              <div>
                <p className="mb-1 text-small text-fog">Matched on (TF-IDF weight):</p>
                <div className="flex flex-wrap gap-1.5">
                  {r.keywords
                    .filter((k) => k.contribution > 0)
                    .slice(0, 6)
                    .map((k) => (
                      <span key={k.term} className="rounded-chip bg-signal/15 px-2 py-0.5 font-mono text-small text-paper">
                        {k.term} <span className="text-fog">{k.weight.toFixed(2)}</span>
                      </span>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {r && typed && r.alternatives.length > 0 && !(r.source?.pid && r.kind === "dataset") && (
        <div className="rise flex max-w-[92%] flex-col gap-1.5">
          <p className="text-small text-fog">
            {r.kind === "classification" ? "Other labels:" : r.ambiguous ? "Choose one:" : "Did you mean…"}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {r.alternatives.map((a) => (
              <button
                key={`${a.id}-${a.question}`}
                type="button"
                disabled={r.kind === "classification"}
                onClick={() => {
                  onAsk(a.question);
                }}
                title={`Similarity ${a.score.toFixed(2)}`}
                className="rounded-chip border border-rule px-3 py-1 text-left text-small text-paper/90 transition-colors enabled:hover:border-signal disabled:cursor-default"
              >
                {truncate(a.question, 70)} <span className="font-mono text-fog">{a.score.toFixed(2)}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {r && typed && (
        <div className="flex gap-1 text-fog">
          <IconButton label="Helpful" active={message.vote === "up"} onClick={() => onVote("up")}>
            <path d="M7 10v11H3V10h4Zm2 11h8.5a2 2 0 0 0 2-1.6l1.4-7A2 2 0 0 0 18.9 10H14l.8-4.2A1.6 1.6 0 0 0 13.2 4L9 10v11Z" />
          </IconButton>
          <IconButton label="Not helpful" active={message.vote === "down"} onClick={() => onVote("down")}>
            <path d="M17 14V3h4v11h-4Zm-2-11H6.5a2 2 0 0 0-2 1.6l-1.4 7A2 2 0 0 0 5.1 14H10l-.8 4.2a1.6 1.6 0 0 0 1.6 1.8L15 14V3Z" />
          </IconButton>
          <IconButton label={copied ? "Copied" : "Copy answer"} active={copied} onClick={copy}>
            <path d="M8 8V4h12v12h-4M4 8h12v12H4z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
          </IconButton>
          {copied && <span className="self-center text-small text-ok">Copied</span>}
        </div>
      )}
    </div>
  );
}

function Confidence({ value, low, similarity }: { value: number; low: boolean; similarity: number | null }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  const why =
    similarity === null
      ? "Model probability"
      : `In our tests, ${pct}% of answers with this similarity (${similarity.toFixed(2)}) were correct.`;
  return (
    <div className="flex items-center gap-3" title={why}>
      <span className="w-24 shrink-0 text-small text-fog">Confidence</span>
      <div
        role="meter"
        aria-label="Confidence"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1.5 flex-1 overflow-hidden rounded-dot bg-rule"
      >
        <div
          className={`h-full rounded-dot transition-[width] duration-700 ease-out ${low ? "bg-warn" : "bg-signal"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="w-10 text-right font-mono text-small text-paper">{pct}%</span>
      {similarity !== null && (
        <span className="hidden font-mono text-small text-fog sm:inline" title="Cosine similarity of the best match">
          sim {similarity.toFixed(2)}
        </span>
      )}
    </div>
  );
}

function Chip({ children, tone, title }: { children: ReactNode; tone?: "warn"; title?: string }) {
  return (
    <span
      title={title}
      className={`rounded-chip border px-2 py-0.5 ${tone === "warn" ? "border-warn/60 text-warn" : "border-rule text-paper/85"}`}
    >
      {children}
    </span>
  );
}

function IconButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={`grid h-8 w-8 place-items-center rounded-chip transition-colors hover:bg-rule hover:text-paper ${active ? "text-signal" : ""}`}
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
        {children}
      </svg>
    </button>
  );
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

function SourceChip({ s }: { s: SourceMeta & { question: string } }) {
  const label = `Source: ${s.pid ?? ""}${s.title ? ` · ${truncate(s.title, 40)}` : ""}${s.date ? ` · ${s.date}` : ""}`;
  // Only http(s) links are rendered as links (the data also has "unverified-forward" etc.).
  const safe = s.url && /^https?:\/\//i.test(s.url) ? s.url : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 rounded-chip border border-rule px-2 py-0.5 text-paper/85">
      <span>{label}</span>
      {s.official && <span className="text-ok">official</span>}
      {safe && (
        <a href={safe} target="_blank" rel="noopener noreferrer nofollow" className="text-signal underline underline-offset-2">
          link ↗
        </a>
      )}
    </span>
  );
}
