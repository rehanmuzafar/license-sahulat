import Lenis from "lenis";
import { useEffect } from "react";

/**
 * Page scroll, read every frame by the scene. Written only by useSmoothScroll.
 */
export const scroll = {
  /** 0 at the top of the document, 1 at the very bottom. */
  progress: 0,
  /** Pixels scrolled. */
  y: 0,
  /** Signed pixels per frame; fast scrolling frosts the glass a little. */
  velocity: 0,
};

/**
 * Smooth scrolling (Lenis) that publishes progress and velocity for the scene.
 * With reduced motion the page keeps native scrolling and only the numbers are
 * published.
 */
export function useSmoothScroll(): void {
  useEffect(() => {
    // No matchMedia (e.g. jsdom) → treat as reduced: native scrolling.
    const reduced =
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const publish = (y: number, velocity: number): void => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      scroll.y = y;
      scroll.progress = Math.min(1, Math.max(0, y / max));
      scroll.velocity = velocity;
    };

    if (reduced) {
      const onScroll = (): void => {
        publish(window.scrollY, 0);
      };
      window.addEventListener("scroll", onScroll, { passive: true });
      onScroll();
      return () => {
        window.removeEventListener("scroll", onScroll);
      };
    }

    const lenis = new Lenis({ lerp: 0.09, smoothWheel: true });
    lenis.on("scroll", (l: Lenis) => {
      publish(l.scroll, l.velocity);
    });
    let frame = 0;
    const loop = (time: number): void => {
      lenis.raf(time);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      lenis.destroy();
      publish(0, 0);
    };
  }, []);
}
