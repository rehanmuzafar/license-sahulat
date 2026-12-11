/**
 * The skull's reaction to a refused sign-in: it shakes its head and its eyes
 * blink red, then it settles. Motion that answers the person's action and shows
 * what happened (design-system principle 1); nothing plays on its own.
 */

export type Reaction = "idle" | "denied";

export const DENIED_MS = 2200;

export const reaction = {
  phase: "idle" as Reaction,
  /** 0→1 across the current reaction. */
  progress: 0,
  startedAt: 0,
};

let raf = 0;

/** Plays the refusal. Without animation it only flips the state briefly. */
export function playDenied(animate: boolean): void {
  cancelAnimationFrame(raf);
  reaction.startedAt = performance.now();
  reaction.progress = animate ? 0 : 1;
  reaction.phase = "denied";
  if (!animate) {
    reaction.phase = "idle";
    return;
  }
  const tick = (): void => {
    reaction.progress = Math.min(1, (performance.now() - reaction.startedAt) / DENIED_MS);
    if (reaction.progress < 1) {
      raf = requestAnimationFrame(tick);
    } else {
      reaction.phase = "idle";
    }
  };
  raf = requestAnimationFrame(tick);
}
