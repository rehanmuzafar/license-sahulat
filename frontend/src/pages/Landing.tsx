import { useEffect, useState } from "react";
import { Header } from "../components/Header";
import { Link } from "../lib/router";
import { scroll, useSmoothScroll, type SceneKind } from "../ui/motion";

interface Section {
  id: string;
  label: string;
  word: string;
  title: string;
  body: string;
  /** Which side the text sits on, opposite the skull on the timeline. */
  side: "left" | "right" | "center";
  scene: SceneKind;
}

const SECTIONS: readonly Section[] = [
  {
    id: "top",
    label: "Top",
    word: "OFFCON",
    title: "Answers from your documents, with the source",
    body: "A chatbot, not an LLM: nothing is generated. OFFCON AI Assistant finds the right passage in the provided dataset, shows where it came from, and says so when the answer isn't there.",
    side: "left",
    scene: "wall",
  },
  {
    id: "retrieve",
    label: "Retrieve",
    word: "TF-IDF",
    title: "Two searches, one answer",
    body: "Lexical search (TF-IDF + BM25) matches exact words, typos and Roman Urdu. A local sentence-embedding model matches meaning, paraphrases and Urdu script. Hybrid fusion combines both.",
    side: "right",
    scene: "network",
  },
  {
    id: "explain",
    label: "Explain",
    word: "EXPLAIN",
    title: "Every answer shows its work",
    body: "Each reply shows the passage verbatim with your words highlighted, its file, page and section, a calibrated confidence and the next best passages. The Lab compares lexical, semantic and hybrid search.",
    side: "left",
    scene: "seats",
  },
  {
    id: "secure",
    label: "Secure",
    word: "SECURE",
    title: "Secure by design",
    body: "With no generative model, prompt injection and system prompt leaks have nothing to attack. Models are pinned and hash-checked, run offline, and the rest of the OWASP Top 10 for LLM apps is closed at the infrastructure level.",
    side: "right",
    scene: "paper",
  },
  {
    id: "ask",
    label: "Ask",
    word: "ASK",
    title: "Ask it something",
    body: "It only knows what is in its dataset, it shows you where each answer comes from, and it tells you how sure it is.",
    side: "center",
    scene: "chain",
  },
];

export const LANDING_WORDS = SECTIONS.map((s) => s.word);
export const LANDING_SCENES = SECTIONS.map((s) => s.scene);

/** Index of the section in view, updated only when it changes. */
function useActiveSection(count: number): number {
  const [active, setActive] = useState(0);
  useEffect(() => {
    let frame = 0;
    const loop = (): void => {
      const i = Math.min(count - 1, Math.round(scroll.progress * (count - 1)));
      setActive((prev) => (prev === i ? prev : i));
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [count]);
  return active;
}

// Text sits opposite the skull; the finale puts the skull above the copy.
const sideClass: Record<Section["side"], string> = {
  left: "justify-center items-start text-left",
  right: "justify-center items-end text-right",
  center: "justify-end items-center pb-[14vh] text-center",
};

/** The landing page: a scroll story over the immersive scene, skull tumbling along. */
export function Landing({ path }: { path: string }) {
  useSmoothScroll();
  const active = useActiveSection(SECTIONS.length);
  const light = SECTIONS[active]?.scene === "paper";

  return (
    <>
      <Header path={path} light={light} />

      <nav aria-label="Sections" className="fixed left-0 top-1/2 z-10 hidden -translate-y-1/2 md:block">
        <ol className="flex flex-col gap-5">
          {SECTIONS.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3">
              <span
                className={`block h-px transition-[width] duration-300 ${i === active ? `w-8 ${light ? "bg-ink" : "bg-paper"}` : `w-3 ${light ? "bg-ink/40" : "bg-fog"}`}`}
              />
              <span
                className={`text-small ${i === active ? (light ? "text-ink" : "text-paper") : light ? "text-ink/50" : "text-fog/60"}`}
              >
                {s.label}
              </span>
            </li>
          ))}
        </ol>
      </nav>

      <main>
        {SECTIONS.map((s, i) => {
          const onPaper = s.scene === "paper";
          const heading = onPaper ? "text-ink" : "text-paper [text-shadow:0_2px_24px_rgb(5_5_8/0.9)]";
          const body = onPaper ? "text-ink/75" : "text-paper/85 [text-shadow:0_1px_16px_rgb(5_5_8/0.95)]";
          const first = i === 0;
          const last = i === SECTIONS.length - 1;
          return (
            <section key={s.id} id={s.id} className={`flex min-h-dvh flex-col px-[8vw] md:px-[10vw] ${sideClass[s.side]}`}>
              {/* A soft scrim keeps the copy readable over the bright parts of the wall. */}
              <div
                className={`-mx-10 -my-8 px-10 py-8 ${
                  onPaper
                    ? "bg-[radial-gradient(closest-side,rgb(230_233_239/0.85),transparent)]"
                    : "bg-[radial-gradient(closest-side,rgb(5_5_8/0.72),transparent)]"
                }`}
              >
                {first ? (
                  <h1 className={`max-w-[16ch] font-display text-h1 font-extrabold font-stretch-expanded leading-[1.02] md:text-display ${heading}`}>
                    {s.title}
                  </h1>
                ) : (
                  <h2 className={`max-w-[18ch] font-display text-h2 font-extrabold font-stretch-expanded leading-[1.05] md:text-h1 ${heading}`}>
                    {s.title}
                  </h2>
                )}
                <p className={`mt-6 max-w-[46ch] text-body md:text-lead ${body} ${s.side === "right" ? "ml-auto" : ""} ${last ? "mx-auto" : ""}`}>
                  {s.body}
                </p>
                {(first || last) && (
                  <div className={`mt-8 flex flex-wrap gap-3 ${last ? "justify-center" : ""}`}>
                    <Link
                      to="/chat"
                      className="rounded-chip bg-signal px-6 py-3 font-semibold text-ink transition-colors hover:bg-paper"
                    >
                      Start chatting
                    </Link>
                    <Link
                      to="/lab"
                      className="rounded-chip border border-rule bg-ink/70 px-6 py-3 text-paper transition-colors hover:border-paper"
                    >
                      See how it learns
                    </Link>
                  </div>
                )}
              </div>
            </section>
          );
        })}
      </main>
    </>
  );
}
