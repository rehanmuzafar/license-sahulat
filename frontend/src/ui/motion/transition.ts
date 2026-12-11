/**
 * The sign-in cinematic: a ripple opens at the centre, the skull rushes the
 * camera until one eye socket fills the frame, and the greeting resolves in the
 * dark. Ported from the OFFCON platform, where solving a challenge and signing
 * in end on the same move.
 *
 * The scene reads `transition` every frame; the DOM subscribes to phase
 * changes only.
 */

export type TransitionPhase = "idle" | "ripple" | "dive" | "dark" | "done";

export const PHASE_MS = { ripple: 1100, dive: 1500, dark: 2200 } as const;
export const TOTAL_MS = PHASE_MS.ripple + PHASE_MS.dive + PHASE_MS.dark;

export const transition = {
  phase: "idle" as TransitionPhase,
  /** 0→1 across the whole sequence. */
  progress: 0,
  startedAt: 0,
};

type Listener = (phase: TransitionPhase) => void;
const listeners = new Set<Listener>();

/** Subscribe to phase changes; returns an unsubscribe for effect cleanup. */
export function onSignInPhase(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function setPhase(next: TransitionPhase): void {
  transition.phase = next;
  for (const fn of listeners) fn(next);
}

/** Phase for a given elapsed time; pure, so it can be tested. */
export function phaseAt(elapsedMs: number): TransitionPhase {
  if (elapsedMs < PHASE_MS.ripple) return "ripple";
  if (elapsedMs < PHASE_MS.ripple + PHASE_MS.dive) return "dive";
  if (elapsedMs < TOTAL_MS) return "dark";
  return "done";
}

let raf = 0;

/**
 * Starts the sequence and resolves when it is over. With `animate` false
 * (reduced motion, no WebGL) it resolves at once and the caller navigates
 * straight away.
 */
export function playSignIn(animate: boolean): Promise<void> {
  if (!animate || transition.phase !== "idle") return Promise.resolve();
  transition.startedAt = performance.now();
  transition.progress = 0;
  setPhase("ripple");

  const tick = (): void => {
    const elapsed = performance.now() - transition.startedAt;
    transition.progress = Math.min(1, elapsed / TOTAL_MS);
    const next = phaseAt(elapsed);
    if (next !== transition.phase) setPhase(next);
    if (next !== "done") raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return new Promise((resolve) => setTimeout(resolve, TOTAL_MS));
}

/** Resets after navigation or an unmount mid-sequence. */
export function resetSignIn(): void {
  cancelAnimationFrame(raf);
  transition.progress = 0;
  setPhase("idle");
}
