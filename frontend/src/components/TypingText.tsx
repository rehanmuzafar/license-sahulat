import { useEffect, useRef } from "react";

/**
 * Types `text` out character by character.
 *
 * SECURITY (OWASP LLM05): bot output is written with `textContent`, so the
 * browser never parses it as HTML. A dataset row containing <script> or
 * <img onerror=...> shows up as harmless text. Never switch this to an HTML sink.
 */
export function TypingText({
  text,
  animate,
  onDone,
  className,
}: {
  text: string;
  animate: boolean;
  onDone?: () => void;
  className?: string;
}) {
  const el = useRef<HTMLParagraphElement>(null);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const node = el.current;
    if (!node) return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
    if (!animate || reduced) {
      node.textContent = text;
      node.classList.remove("caret");
      done.current?.();
      return;
    }
    // ~1.2 s in total whatever the length, so long answers don't keep people waiting.
    const step = Math.max(1, Math.ceil(text.length / 70));
    let i = 0;
    node.textContent = "";
    node.classList.add("caret");
    const timer = window.setInterval(() => {
      i = Math.min(text.length, i + step);
      node.textContent = text.slice(0, i);
      if (i >= text.length) {
        window.clearInterval(timer);
        node.classList.remove("caret");
        done.current?.();
      }
    }, 16);
    return () => {
      window.clearInterval(timer);
    };
  }, [text, animate]);

  return <p ref={el} className={`whitespace-pre-wrap break-words ${className ?? ""}`} />;
}
