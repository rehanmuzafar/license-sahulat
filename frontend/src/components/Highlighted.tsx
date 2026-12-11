import type { ReactNode } from "react";

/**
 * Shows a passage with the query's words marked, and the best-matching sentence underlined.
 *
 * SECURITY (OWASP LLM05): the text is split into plain strings and wrapped in React
 * elements; nothing is ever parsed as HTML, so a passage containing <script> stays text.
 */
export function Highlighted({ text, terms, sentence }: { text: string; terms: string[]; sentence?: string | null }) {
  const parts: ReactNode[] = [];
  const marked = (chunk: string, keyBase: string): ReactNode[] => {
    const words = terms.filter((t) => t.length >= 3).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    if (!words.length) return [chunk];
    // Whole words or word starts, any case: "library" also marks "Library" and "libraries".
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${words.join("|")})[\\p{L}\\p{N}]*`, "giu");
    const out: ReactNode[] = [];
    let last = 0;
    for (const m of chunk.matchAll(re)) {
      if (m.index > last) out.push(chunk.slice(last, m.index));
      out.push(
        <mark key={`${keyBase}-${m.index}`} className="rounded-chip bg-signal/30 px-0.5 text-paper">
          {m[0]}
        </mark>,
      );
      last = m.index + m[0].length;
    }
    if (last < chunk.length) out.push(chunk.slice(last));
    return out;
  };
  const at = sentence ? text.indexOf(sentence) : -1;
  if (at >= 0 && sentence) {
    parts.push(...marked(text.slice(0, at), "a"));
    parts.push(
      <span key="best" className="underline decoration-signal decoration-2 underline-offset-4" title="Closest sentence to your question">
        {marked(sentence, "b")}
      </span>,
    );
    parts.push(...marked(text.slice(at + sentence.length), "c"));
  } else {
    parts.push(...marked(text, "a"));
  }
  return <p className="whitespace-pre-wrap break-words">{parts}</p>;
}

/** "handbook.pdf · p. 3–4 · Library rules" */
export function sourceLabel(s: { file?: string | null; page?: number | null; page_end?: number | null; section?: string | null; question?: string }): string {
  const bits: string[] = [];
  if (s.file) bits.push(s.file.split("/").pop() ?? s.file);
  if (s.page) bits.push(s.page_end && s.page_end !== s.page ? `p. ${s.page}–${s.page_end}` : `p. ${s.page}`);
  if (s.section) bits.push(s.section);
  return bits.length ? bits.join(" · ") : (s.question ?? "");
}
