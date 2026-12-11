import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, MAX_MESSAGE, pct, type ClassifierMetrics, type Metrics, type Reply, type RetrievalMetrics, type SweepRow } from "../lib/api";

/** Explainability and evaluation: everything the viva asks about, on one page. */
export function Lab() {
  const [m, setM] = useState<Metrics | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    api
      .metrics()
      .then(setM)
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : "Could not load metrics");
      });
  }, []);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-3 pb-16 pt-20 sm:px-[4vw]">
      <header className="glass rounded-panel p-5">
        <p className="font-mono text-small text-signal">/lab</p>
        <h1 className="font-display text-h2 font-extrabold font-stretch-expanded">How the model learns and how well it does</h1>
        <p className="mt-2 max-w-[70ch] text-fog">
          Hybrid search over one dataset: TF-IDF/BM25 built from scratch, plus a pretrained sentence-embedding model used
          only for search. Nothing is generated. Scores below come from questions the index did not see verbatim:
          held-out wordings, typo&apos;d copies, hand-written questions, and off-topic questions it should refuse.
        </p>
      </header>

      {error && <p className="glass rounded-panel p-4 text-alarm">{error}</p>}
      {!m && !error && <p className="glass rounded-panel p-4 text-fog">Loading metrics…</p>}

      {m && (
        <>
          <Tiles m={m} />
          {m.retrieval && <Comparison r={m.retrieval} />}
          <Explain />
          {m.classifier && <ConfusionMatrix c={m.classifier} title={m.mode === "classify" ? "Classifier" : "Intent classifier"} />}
          {m.threshold_sweep && m.threshold_sweep.length > 0 && (
            <Sweep rows={m.threshold_sweep} current={m.threshold} recommended={m.recommended_threshold} ood={m.ood_questions} />
          )}
          <div className="grid gap-6 lg:grid-cols-2">
            <DatasetCard m={m} />
            <ModelCard m={m} />
          </div>
        </>
      )}
    </main>
  );
}

function Panel({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="glass rounded-panel p-5">
      <h2 className="font-display text-h3 font-extrabold font-stretch-expanded">{title}</h2>
      {sub && <p className="mt-1 max-w-[80ch] text-small text-fog">{sub}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="glass rounded-panel p-4">
      <p className="text-small text-fog">{label}</p>
      <p className="mt-1 font-display text-h2 font-extrabold tabular-nums font-stretch-expanded">{value}</p>
      {sub && <p className="mt-1 text-small text-fog/80">{sub}</p>}
    </div>
  );
}

function Tiles({ m }: { m: Metrics }) {
  const tiles: { label: string; value: string; sub?: string }[] = [];
  const r = m.retrieval;
  const active = r ? r.comparison[r.active_mode] : undefined;
  if (r && active?.all) {
    tiles.push({ label: `Recall@1 (${r.active_mode})`, value: pct(active.all.r1), sub: `Recall@3 ${pct(active.all.r3)} · n=${active.all.n}` });
    tiles.push({ label: "MRR", value: (active.all.mrr ?? 0).toFixed(3), sub: "mean of 1/rank of the right answer" });
    const para = active["eval file"] ?? active["held-out"];
    if (para) tiles.push({ label: "Recall@1, paraphrased questions", value: pct(para.r1), sub: `${active["eval file"] ? "hand-written eval file" : "held-out wordings"} · n=${para.n}` });
  }
  if (m.classifier) {
    tiles.push({ label: "Accuracy", value: pct(m.classifier.accuracy), sub: `${m.classifier.n_test} test rows (20% stratified)` });
    tiles.push({ label: "Macro F1", value: pct(m.classifier.f1_macro), sub: `P ${pct(m.classifier.precision_macro)} · R ${pct(m.classifier.recall_macro)}` });
  }
  const best = m.threshold_sweep?.find((x) => Math.abs(x.threshold - m.threshold) < 1e-9);
  if (best?.ood_rejected != null) tiles.push({ label: "Off-topic refused", value: pct(best.ood_rejected, 0), sub: `at threshold ${m.threshold}` });
  tiles.push({ label: "Training time", value: `${m.training_seconds.toFixed(1)} s`, sub: `${m.dataset.rows_clean} rows · ${m.mode} mode` });
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{tiles.map((t) => <Tile key={t.label} {...t} />)}</div>;
}

/** Lexical vs semantic vs hybrid on the same questions: the core result of the evaluation. */
function Comparison({ r }: { r: RetrievalMetrics }) {
  const sets = ["all", ...r.sets];
  const modes = Object.keys(r.comparison);
  const sweep = r.alpha_sweep.filter((a) => a.fusion === "weighted");
  const bestR1 = (set: string): number => Math.max(...modes.map((m) => r.comparison[m]?.[set]?.r1 ?? 0));
  return (
    <Panel
      title="Lexical vs semantic vs hybrid"
      sub={`The same test questions searched three ways. Lexical = TF-IDF + BM25 (exact words, typos, Roman Urdu). Semantic = pretrained sentence embeddings (meaning, paraphrases, Urdu script). Hybrid = ${r.fusion === "rrf" ? "Reciprocal Rank Fusion" : `(1 − α)·lexical + α·semantic, α = ${r.alpha}`}. In use: ${r.active_mode}.`}
    >
      {r.fallback_reason && <p className="mb-3 text-small text-warn">Semantic search is off: {r.fallback_reason}</p>}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-small">
          <thead className="text-fog">
            <tr>
              <th className="py-1 text-left font-normal">retriever</th>
              {sets.map((s) => (
                <th key={s} colSpan={3} className="py-1 text-center font-normal">
                  {s} <span className="text-fog/70">(n={r.comparison.lexical?.[s]?.n ?? 0})</span>
                </th>
              ))}
            </tr>
            <tr>
              <th />
              {sets.map((s) => (
                <th key={s} colSpan={3} className="pb-1 font-normal">
                  <span className="grid grid-cols-3 text-right font-mono text-fog/80">
                    <span>R@1</span>
                    <span>R@3</span>
                    <span>MRR</span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="font-mono">
            {modes.map((mode) => (
              <tr key={mode} className={`border-t border-rule ${mode === r.active_mode ? "text-paper" : "text-paper/70"}`}>
                <td className="py-1.5 font-sans">
                  {mode}
                  {mode === r.active_mode && <span className="ml-1.5 rounded-chip bg-signal/20 px-1.5 text-small text-signal">in use</span>}
                </td>
                {sets.map((s) => {
                  const x = r.comparison[mode]?.[s];
                  const top = x?.r1 != null && x.r1 === bestR1(s);
                  return (
                    <td key={s} colSpan={3} className="py-1.5">
                      <span className="grid grid-cols-3 text-right">
                        <span className={top ? "font-semibold text-signal" : ""}>{pct(x?.r1, 0)}</span>
                        <span>{pct(x?.r3, 0)}</span>
                        <span>{(x?.mrr ?? 0).toFixed(2)}</span>
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-small text-fog">
        Recall@k = share of questions whose right answer is in the top k. MRR = mean of 1/rank (1 if first, 0.5 if
        second…). Best Recall@1 per column in purple.
      </p>
      {sweep.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 text-small text-fog">
            Choosing α (judged on “{r.alpha_basis}”: paraphrased questions are the fair test; copied fragments always favour
            lexical)
          </p>
          <div className="flex flex-wrap gap-2 font-mono text-small">
            {sweep.map((a) => (
              <span
                key={a.alpha}
                title={`α ${a.alpha}: Recall@1 ${pct(a.r1)}, MRR ${(a.mrr ?? 0).toFixed(3)}`}
                className={`rounded-chip border px-2 py-1 ${a.alpha === r.alpha ? "border-signal text-paper" : "border-rule text-fog"}`}
              >
                α {a.alpha}: {pct(a.r1, 0)} · {(a.mrr ?? 0).toFixed(2)}
              </span>
            ))}
          </div>
        </div>
      )}
    </Panel>
  );
}

/** Type a question and see which words carried the match, and by how much. */
function Explain() {
  const [q, setQ] = useState("hostel ki fees kitni hai?");
  const [res, setRes] = useState<{ q: string; r: Reply } | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(e?: FormEvent): Promise<void> {
    e?.preventDefault();
    if (!q.trim() || busy) return;
    setBusy(true);
    try {
      setRes({ q, r: await api.chat(q) });
    } catch {
      setRes(null);
    } finally {
      setBusy(false);
    }
  }

  const weights = new Map<string, number>();
  for (const k of res?.r.keywords ?? []) if (!k.term.includes(" ")) weights.set(k.term, k.weight);
  const max = Math.max(0.01, ...weights.values());

  return (
    <Panel
      title="Explain a query"
      sub="Each word of your question gets a TF-IDF weight: high when the word is rare in the dataset (informative), low when it is everywhere. Matching words are highlighted by weight."
    >
      <form onSubmit={(e) => void run(e)} className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="explain" className="sr-only">
          Question to explain
        </label>
        <input
          id="explain"
          value={q}
          maxLength={MAX_MESSAGE}
          onChange={(e) => {
            setQ(e.target.value);
          }}
          className="min-h-11 flex-1 rounded-chip border border-rule bg-ink/70 px-3 text-paper focus:border-signal focus:outline-none"
        />
        <button type="submit" disabled={busy} className="h-11 rounded-chip bg-signal px-5 font-semibold text-ink hover:bg-paper disabled:opacity-50">
          Explain
        </button>
      </form>

      {res && (
        <div className="rise mt-5 space-y-4">
          <p className="flex flex-wrap gap-x-1.5 gap-y-3 text-lead leading-relaxed">
            {res.q.split(/\s+/).map((word, i) => {
              const w = weights.get(word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""));
              return (
                <span key={i} className="inline-flex flex-col items-center">
                  <span
                    className="rounded-chip px-1.5"
                    // Opacity encodes the weight: one hue, light to strong (a sequential scale).
                    style={w ? { backgroundColor: `rgb(168 85 247 / ${0.15 + 0.6 * (w / max)})` } : undefined}
                  >
                    {word}
                  </span>
                  <span className="font-mono text-small text-fog">{w ? w.toFixed(2) : " "}</span>
                </span>
              );
            })}
          </p>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="text-small text-fog">Answer ({res.r.kind}, confidence {pct(res.r.confidence, 0)})</p>
              <p className="mt-1 whitespace-pre-wrap">{res.r.answer}</p>
              {res.r.source && <p className="mt-2 text-small text-fog">Matched entry #{res.r.source.id}: “{res.r.source.question}”</p>}
            </div>
            {res.r.keywords.length > 0 && (
              <div>
                <p className="mb-2 text-small text-fog">Share of the match per term (query weight × entry weight)</p>
                <Bars rows={res.r.keywords.filter((k) => k.contribution > 0).map((k) => ({ label: k.term, value: k.contribution }))} format={(v) => v.toFixed(3)} />
              </div>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

/** Horizontal bars, one series: <= 20px thick, value at the tip, rounded data end. */
function Bars({ rows, format }: { rows: { label: string; value: number }[]; format: (v: number) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.label} className="grid grid-cols-[8rem_1fr] items-center gap-3 text-small" title={`${r.label}: ${format(r.value)}`}>
          <span className="truncate text-right text-paper/85">{r.label}</span>
          <span className="flex items-center gap-2">
            <span className="h-3.5 rounded-r-[4px] bg-signal" style={{ width: `${(r.value / max) * 85}%` }} />
            <span className="font-mono text-fog">{format(r.value)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function ConfusionMatrix({ c, title }: { c: ClassifierMetrics; title: string }) {
  const [hover, setHover] = useState<{ t: string; p: string; n: number } | null>(null);
  const max = Math.max(1, ...c.confusion_matrix.flat());
  return (
    <Panel
      title={`${title}: confusion matrix`}
      sub={`Rows are the true label, columns the predicted one, on the ${c.n_test}-row test split. The diagonal is correct; anything off it is a mistake. ${c.model}.`}
    >
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="overflow-x-auto">
          <table className="border-separate border-spacing-[2px] text-small">
            <thead>
              <tr>
                <th className="p-1 text-left font-normal text-fog">true ↓ / predicted →</th>
                {c.labels.map((l) => (
                  <th key={l} className="h-28 w-10 p-1 align-bottom font-normal text-fog">
                    <span className="inline-block max-w-[7rem] origin-bottom-left translate-x-4 -rotate-45 truncate whitespace-nowrap">{l}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {c.confusion_matrix.map((row, i) => (
                <tr key={c.labels[i]}>
                  <th className="max-w-[9rem] truncate p-1 pr-3 text-right font-normal text-paper/85">{c.labels[i]}</th>
                  {row.map((n, j) => {
                    const t = c.labels[i] ?? "";
                    const p = c.labels[j] ?? "";
                    const diag = i === j;
                    return (
                      <td
                        key={p}
                        onMouseEnter={() => {
                          setHover({ t, p, n });
                        }}
                        onMouseLeave={() => {
                          setHover(null);
                        }}
                        className={`h-10 w-10 rounded-chip text-center font-mono ${n === 0 ? "bg-ink/60 text-fog/40" : n / max > 0.5 ? "text-ink" : "text-paper"} ${!diag && n > 0 ? "outline outline-1 outline-warn/70" : ""}`}
                        style={n > 0 ? { backgroundColor: `rgb(168 85 247 / ${0.18 + 0.82 * (n / max)})` } : undefined}
                      >
                        {n}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 h-5 text-small text-fog" aria-live="polite">
            {hover ? `True “${hover.t}” predicted as “${hover.p}”: ${hover.n} row${hover.n === 1 ? "" : "s"}` : "Hover a cell for details. Outlined cells are mistakes."}
          </p>
        </div>
        <div className="space-y-4">
          <table className="w-full text-small">
            <thead className="text-fog">
              <tr>
                <th className="py-1 text-left font-normal">label</th>
                <th className="py-1 text-right font-normal">precision</th>
                <th className="py-1 text-right font-normal">recall</th>
                <th className="py-1 text-right font-normal">F1</th>
                <th className="py-1 text-right font-normal">n</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {Object.entries(c.per_class).map(([label, s]) => (
                <tr key={label} className="border-t border-rule">
                  <td className="max-w-[8rem] truncate py-1 font-sans">{label}</td>
                  <td className="py-1 text-right">{s.precision.toFixed(2)}</td>
                  <td className="py-1 text-right">{s.recall.toFixed(2)}</td>
                  <td className="py-1 text-right">{s.f1.toFixed(2)}</td>
                  <td className="py-1 text-right text-fog">{s.support}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="rounded-panel border border-rule p-3 text-small">
            <p className="text-fog">Model comparison (macro F1, same split)</p>
            <p className="mt-1 font-mono">Logistic regression {pct(c.comparison.logistic_regression)}</p>
            <p className="font-mono">Linear SVM {pct(c.comparison.linear_svc)}</p>
            {c.cross_validation && (
              <p className="mt-2 text-fog">
                {c.cross_validation.folds}-fold cross-validation F1: {pct(c.cross_validation.f1_mean)} ± {(c.cross_validation.f1_std * 100).toFixed(1)}
              </p>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

/** Threshold sweep: two lines on one 0-100% axis, direct-labelled, with a hover readout. */
function Sweep({ rows, current, recommended, ood }: { rows: SweepRow[]; current: number; recommended: number | null; ood: number }) {
  const [hover, setHover] = useState<SweepRow | null>(null);
  const [table, setTable] = useState(false);
  const W = 640;
  const H = 260;
  const pad = { l: 40, r: 120, t: 12, b: 34 };
  const xs = rows.map((r) => r.threshold);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const x = (t: number): number => pad.l + ((t - x0) / (x1 - x0 || 1)) * (W - pad.l - pad.r);
  const y = (v: number): number => pad.t + (1 - v) * (H - pad.t - pad.b);
  const series = [
    { key: "answered_correct" as const, name: "Real questions answered correctly", short: "Answered right", color: "#a855f7" },
    { key: "ood_rejected" as const, name: "Off-topic questions refused", short: "Off-topic refused", color: "#3b9eff" },
  ];
  const path = (k: "answered_correct" | "ood_rejected"): string =>
    rows
      .filter((r) => r[k] !== null)
      .map((r, i) => `${i ? "L" : "M"}${x(r.threshold).toFixed(1)},${y(r[k] ?? 0).toFixed(1)}`)
      .join(" ");
  const last = rows[rows.length - 1];
  const step = rows.length > 1 ? x(rows[1]?.threshold ?? 0) - x(rows[0]?.threshold ?? 0) : 20;

  return (
    <Panel
      title="Choosing the “I don't know” threshold"
      sub={`Raise the threshold and the bot refuses more of the ${ood} off-topic questions, but also starts refusing real ones. train.py recommends the threshold with the best balance of the two.`}
    >
      <div className="mb-3 flex flex-wrap items-center gap-4 text-small">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-2 text-paper/85">
            <span className="h-0.5 w-5 rounded-dot" style={{ backgroundColor: s.color }} />
            {s.name}
          </span>
        ))}
        <button type="button" onClick={() => setTable((v) => !v)} className="ml-auto rounded-chip border border-rule px-3 py-1 text-fog hover:border-paper hover:text-paper">
          {table ? "Show chart" : "Show table"}
        </button>
      </div>

      {table ? (
        <div className="overflow-x-auto">
          <table className="w-full text-small">
            <thead className="text-fog">
              <tr>
                <th className="py-1 text-left font-normal">threshold</th>
                <th className="py-1 text-right font-normal">answered right</th>
                <th className="py-1 text-right font-normal">answered wrong</th>
                <th className="py-1 text-right font-normal">off-topic refused</th>
                <th className="py-1 text-right font-normal">balanced</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {rows.map((r) => (
                <tr key={r.threshold} className={`border-t border-rule ${r.threshold === current ? "text-signal" : ""}`}>
                  <td className="py-1">
                    {r.threshold.toFixed(2)}
                    {r.threshold === current ? " (current)" : r.threshold === recommended ? " (recommended)" : ""}
                  </td>
                  <td className="py-1 text-right">{pct(r.answered_correct)}</td>
                  <td className="py-1 text-right">{pct(r.answered_wrong)}</td>
                  <td className="py-1 text-right">{pct(r.ood_rejected)}</td>
                  <td className="py-1 text-right">{pct(r.balanced)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Threshold sweep chart">
            {[0, 0.5, 1].map((v) => (
              <g key={v}>
                <line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} stroke="#2a2542" strokeWidth="1" />
                <text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="#a09cc0">
                  {v * 100}%
                </text>
              </g>
            ))}
            {rows.filter((_, i) => i % 3 === 0).map((r) => (
              <text key={r.threshold} x={x(r.threshold)} y={H - 12} textAnchor="middle" fontSize="11" fill="#a09cc0">
                {r.threshold.toFixed(2)}
              </text>
            ))}
            <text x={(W - pad.r + pad.l) / 2} y={H} textAnchor="middle" fontSize="11" fill="#a09cc0">
              threshold
            </text>
            <line x1={x(current)} x2={x(current)} y1={pad.t} y2={H - pad.b} stroke="#edebff" strokeWidth="1" />
            <text x={x(current) + 4} y={pad.t + 10} fontSize="11" fill="#edebff">
              current {current}
            </text>
            {recommended !== null && recommended !== current && (
              <>
                <line x1={x(recommended)} x2={x(recommended)} y1={pad.t + 16} y2={H - pad.b} stroke="#a09cc0" strokeWidth="1" />
                <text x={x(recommended) + 4} y={pad.t + 26} fontSize="11" fill="#a09cc0">
                  recommended {recommended}
                </text>
              </>
            )}
            {series.map((s) => (
              <path key={s.key} d={path(s.key)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {last &&
              series.map((s, i) => {
                const v = last[s.key];
                if (v === null) return null;
                // End labels sit apart even when the two lines finish at the same value.
                const ly = y(v) + (i === 0 ? -6 : 14);
                return (
                  <g key={s.key}>
                    <circle cx={x(last.threshold)} cy={y(v)} r="4" fill={s.color} stroke="#16122c" strokeWidth="2" />
                    <text x={x(last.threshold) + 8} y={ly} fontSize="11" fill="#edebff">
                      {s.short}
                    </text>
                  </g>
                );
              })}
            {hover && (
              <>
                <line x1={x(hover.threshold)} x2={x(hover.threshold)} y1={pad.t} y2={H - pad.b} stroke="#a09cc0" strokeWidth="1" />
                {series.map((s) =>
                  hover[s.key] === null ? null : (
                    <circle key={s.key} cx={x(hover.threshold)} cy={y(hover[s.key] ?? 0)} r="4.5" fill={s.color} stroke="#16122c" strokeWidth="2" />
                  ),
                )}
              </>
            )}
            {rows.map((r) => (
              <rect
                key={r.threshold}
                x={x(r.threshold) - step / 2}
                y={pad.t}
                width={step}
                height={H - pad.t - pad.b}
                fill="transparent"
                onMouseEnter={() => {
                  setHover(r);
                }}
                onMouseLeave={() => {
                  setHover(null);
                }}
              />
            ))}
          </svg>
          <p className="h-5 text-small text-fog" aria-live="polite">
            {hover
              ? `Threshold ${hover.threshold.toFixed(2)}: ${pct(hover.answered_correct)} answered right, ${pct(hover.answered_wrong)} answered wrong, ${pct(hover.ood_rejected)} off-topic refused`
              : "Hover the chart to read each threshold."}
          </p>
        </div>
      )}
    </Panel>
  );
}

function DatasetCard({ m }: { m: Metrics }) {
  const d = m.dataset;
  const labels = d.labels ? Object.entries(d.labels).sort((a, b) => b[1] - a[1]) : [];
  return (
    <Panel title="Dataset" sub={`${d.file} · cleaned before training: empty rows and duplicates dropped, emails, phone numbers and CNICs replaced with placeholders.`}>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-small sm:grid-cols-3">
        {d.passages != null && <Stat k="Passages" v={d.passages} />}
        {d.words_per_passage && <Stat k="Words / passage" v={`${d.words_per_passage.min}–${d.words_per_passage.max} (median ${d.words_per_passage.median})`} />}
        {d.files && <Stat k="Files" v={d.files.length} />}
        <Stat k="Rows in file" v={d.rows_raw} />
        <Stat k="Rows after cleaning" v={d.rows_clean} />
        <Stat k="Duplicates dropped" v={d.dropped_duplicates} />
        <Stat k="Empty dropped" v={d.dropped_empty} />
        <Stat k="PII scrubbed" v={d.pii_scrubbed} />
        <Stat k="Avg words / entry" v={d.avg_words} />
        {d.unique_answers > 0 && <Stat k="Unique answers" v={d.unique_answers} />}
      </dl>
      {labels.length > 0 && (
        <div className="mt-5">
          <p className="mb-2 text-small text-fog">Rows per label</p>
          <Bars rows={labels.map(([label, value]) => ({ label, value }))} format={(v) => String(v)} />
        </div>
      )}
      <p className="mt-4 break-all font-mono text-small text-fog">dataset sha256 {d.sha256}</p>
    </Panel>
  );
}

function ModelCard({ m }: { m: Metrics }) {
  return (
    <Panel
      title="Index"
      sub={m.model.format === "index"
        ? "Saved without pickle (JSON, .npz, .npy) with a SHA256 manifest; the API verifies every file before loading. The embedding model's weights are pinned to a revision and hash-checked too."
        : "Saved with joblib. The API checks this SHA256 before loading, because loading a joblib (pickle) file can run code."}
    >
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-small sm:grid-cols-3">
        <Stat k="Mode" v={m.mode} />
        <Stat k="Threshold" v={m.threshold} />
        <Stat k="Recommended" v={m.recommended_threshold ?? "–"} />
        {m.model.word_features != null && <Stat k="Word n-gram features" v={m.model.word_features.toLocaleString()} />}
        {m.model.char_features != null && <Stat k="Char n-gram features" v={m.model.char_features.toLocaleString()} />}
        <Stat k="Model size" v={`${m.model.size_kb} KB`} />
        <Stat k="Trained" v={new Date(m.trained_at).toLocaleString()} />
        <Stat k="Training time" v={`${m.training_seconds} s`} />
        <Stat k="scikit-learn" v={m.versions.sklearn ?? "–"} />
        {m.model.embedding && <Stat k="Embedding model" v={m.model.embedding.model.split("/").pop() ?? ""} />}
        {m.model.embedding && <Stat k="Pinned revision" v={m.model.embedding.revision} />}
        {m.model.embedding && <Stat k="Vector size" v={m.model.embedding.dim} />}
      </dl>
      <p className="mt-4 text-small text-fog">
        Score weights:{" "}
        {Object.entries(m.model.weights ?? {})
          .map(([k, v]) => `${k} ${v}`)
          .join(" · ")}
      </p>
      <p className="mt-2 break-all font-mono text-small text-fog">model sha256 {m.model.sha256}</p>
    </Panel>
  );
}

function Stat({ k, v }: { k: string; v: string | number }) {
  return (
    <div>
      <dt className="text-fog">{k}</dt>
      <dd className="font-mono text-paper">{v}</dd>
    </div>
  );
}
