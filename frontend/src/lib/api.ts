/** Typed client for the chatbot API. Same origin: nginx proxies /api to the backend. */

export interface Keyword {
  term: string;
  weight: number;
  contribution: number;
}

/** Where a passage comes from (docs mode). */
export interface SourceMeta {
  file?: string | null;
  page?: number | null;
  page_end?: number | null;
  section?: string | null;
  chunk_id?: number | null;
  /** kb mode: passage id (L12), title, source URL (only http/https), date, language, trust flags. */
  pid?: string | null;
  title?: string | null;
  url?: string | null;
  date?: string | null;
  lang?: string | null;
  official?: boolean;
  region?: string | null;
  outdated?: boolean;
}

export interface Alternative extends SourceMeta {
  id: number;
  question: string;
  answer: string;
  score: number;
}

export interface Reply {
  answer: string;
  confidence: number;
  fallback: boolean;
  kind: "dataset" | "smalltalk" | "fallback" | "classification" | "blocked" | "privacy";
  source: ({ id: number; question: string; label: string | null; score?: number } & SourceMeta) | null;
  alternatives: Alternative[];
  keywords: Keyword[];
  intent: { label: string; confidence: number } | null;
  /** Spelling fixes learned from the dataset vocabulary, e.g. { grd: "grade" }. */
  corrections?: Record<string, string>;
  /** Below the threshold but close: the bot asks "Did you mean…?" instead of answering. */
  near_miss?: boolean;
  /** Raw cosine similarity of the best match (confidence is this, calibrated on our tests). */
  similarity?: number | null;
  /** Two different answers scored almost the same: the user is asked to pick one. */
  ambiguous?: boolean;
  /** Query words (and spelling fixes) present in the answer, to highlight. */
  highlights?: string[];
  /** Docs mode: the sentence of the passage closest in meaning to the question. */
  best_sentence?: string | null;
  retriever?: "lexical" | "semantic" | "hybrid" | null;
  /** kb mode: sources disagree, other-region passage, ignored scam/injection passage, masked CNIC. */
  warnings?: string[];
  conflict?: { chosen: string; others: string[] } | null;
}

export interface RankStats {
  r1: number | null;
  r3: number | null;
  mrr: number | null;
  n: number;
}

export interface RetrievalMetrics {
  active_mode: "lexical" | "semantic" | "hybrid";
  fusion: string;
  alpha: number;
  sets: string[];
  /** mode -> eval set ("all", "typos", "held-out", "eval file", ...) -> stats */
  comparison: Record<string, Record<string, RankStats>>;
  alpha_sweep: ({ alpha: number; fusion: string } & RankStats)[];
  alpha_basis: string;
  fallback_reason: string | null;
}

export interface SweepRow {
  threshold: number;
  answered_correct: number;
  answered_wrong: number;
  ood_rejected: number | null;
  balanced: number;
}

export interface ClassifierMetrics {
  model: string;
  n_train: number;
  n_test: number;
  accuracy: number;
  precision_macro: number;
  recall_macro: number;
  f1_macro: number;
  labels: string[];
  confusion_matrix: number[][];
  per_class: Record<string, { precision: number; recall: number; f1: number; support: number }>;
  comparison: { logistic_regression: number; linear_svc: number };
  cross_validation: { folds: number; f1_mean: number; f1_std: number } | null;
}

export interface Metrics {
  mode: "qa" | "docs" | "classify";
  threshold: number;
  recommended_threshold: number | null;
  trained_at: string;
  training_seconds: number;
  dataset: {
    file: string;
    files?: string[];
    passages?: number;
    words_per_passage?: { min: number; median: number; max: number };
    sha256: string;
    rows_raw: number;
    rows_clean: number;
    dropped_empty: number;
    dropped_duplicates: number;
    pii_scrubbed: number;
    avg_words: number;
    unique_answers: number;
    labels?: Record<string, number>;
  };
  retrieval?: RetrievalMetrics;
  classifier?: ClassifierMetrics | null;
  threshold_sweep?: SweepRow[];
  model: {
    format?: "index" | "joblib";
    sha256: string;
    size_kb: number;
    word_features?: number | null;
    char_features?: number | null;
    embedding?: { model: string; revision: string; dim: number } | null;
    weights?: Record<string, number>;
  };
  versions: Record<string, string>;
  ood_questions: number;
}

const TIMEOUT_MS = 10_000;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(path, { ...init, signal: ctrl.signal });
    if (res.status === 429) throw new Error("Too many messages. Wait a moment and try again.");
    if (!res.ok) throw new Error("The assistant is unavailable right now.");
    return (await res.json()) as T;
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw new Error("The assistant took too long to answer.");
    throw e instanceof Error ? e : new Error("Network error");
  } finally {
    clearTimeout(timer);
  }
}

export const MAX_MESSAGE = 500;

export const api = {
  chat: (message: string) =>
    request<Reply>("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    }),
  metrics: () => request<Metrics>("/api/metrics"),
  suggestions: () => request<{ suggestions: string[] }>("/api/suggestions"),
};

export const pct = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined ? "–" : `${(x * 100).toFixed(digits)}%`;
