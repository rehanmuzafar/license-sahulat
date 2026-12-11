/**
 * The neon cycle: the immersive scene's accent drifts through a ring of stops
 * (one lap ≈ 38 s). A lead and a trail colour are published so shaders have
 * two hues to work across. One writer (the scene driver), many readers.
 * Immersive surfaces only; exam surfaces use the static tokens (D-028).
 */

export type Rgb = [number, number, number];

// Brand hues only (OFFCON: violet, blue, cyan, live pink). Acid green and
// yellow were dropped: they read as foreign to the theme.
const STOPS: readonly Rgb[] = [
  [0.18, 0.36, 1.0], // electric blue
  [0.55, 0.36, 0.97], // violet, the brand anchor
  [0.78, 0.4, 0.95], // magenta-violet
  [0.13, 0.83, 0.93], // cyan
];

/** Number of stops in the ring; sampling wraps after this many. */
export const STOP_COUNT = STOPS.length;

const SECONDS_PER_STOP = 9.6;

export const neon = {
  phase: 0,
  lead: [0.18, 0.36, 1.0] as Rgb,
  trail: [0.13, 0.83, 0.93] as Rgb,
};

/** Samples the ring at `position` (in stops) with smoothstep between stops. */
export function sampleRing(position: number, out: Rgb): Rgb {
  const n = STOPS.length;
  const wrapped = ((position % n) + n) % n;
  const i = Math.floor(wrapped);
  const a = STOPS[i];
  const b = STOPS[(i + 1) % n];
  if (!a || !b) return out;
  const t = wrapped - i;
  const e = t * t * (3 - 2 * t);
  out[0] = a[0] + (b[0] - a[0]) * e;
  out[1] = a[1] + (b[1] - a[1]) * e;
  out[2] = a[2] + (b[2] - a[2]) * e;
  return out;
}

/** Called once per frame by the scene driver. */
export function advanceNeon(dt: number): void {
  neon.phase += dt / SECONDS_PER_STOP;
  sampleRing(neon.phase, neon.lead);
  sampleRing(neon.phase - 1, neon.trail);
}
