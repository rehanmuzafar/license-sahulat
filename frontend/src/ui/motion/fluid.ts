/**
 * Pointer input for the liquid trail (FluidTrail): each move becomes one or
 * more "splats" — a push of velocity at a point — that the fluid simulation
 * applies on the next frame. A fast flick between two pointer events is
 * filled in with evenly spaced splats so the stroke stays continuous.
 * Coordinates are normalised screen space (0..1, y up, matching gl_FragCoord);
 * velocities are in screen heights per second.
 */

export interface Splat {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/** Splat radius as a fraction of the screen height (the trail's half-width). */
export const SPLAT_RADIUS = 0.012;

/** Largest gap between splats along a stroke, in screen heights. */
const SPACING = SPLAT_RADIUS * 0.6;

/** At most this many splats per frame (a flick across the screen). */
export const MAX_SPLATS = 24;

/** Faster than this (screen heights per second) is clamped: no explosions. */
const MAX_SPEED = 6;

const queue: Splat[] = [];
let last: { x: number; y: number; t: number } | null = null;

/** Seconds since the last splat; the simulation sleeps once it has settled. */
let lastSplat = -Infinity;

/**
 * Called from the pointer listener. `aspect` is width / height, so distances
 * are measured in screen heights in both directions.
 */
export function pushPointer(x: number, y: number, t: number, aspect: number): void {
  const prev = last;
  last = { x, y, t };
  if (!prev) return;
  const dt = Math.max(1 / 240, Math.min(0.1, t - prev.t));
  const dx = (x - prev.x) * aspect;
  const dy = y - prev.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1e-5) return;
  let vx = dx / dt;
  let vy = dy / dt;
  const speed = Math.hypot(vx, vy);
  if (speed > MAX_SPEED) {
    vx *= MAX_SPEED / speed;
    vy *= MAX_SPEED / speed;
  }
  const steps = Math.min(MAX_SPLATS, Math.max(1, Math.ceil(dist / SPACING)));
  for (let i = 1; i <= steps; i++) {
    const f = i / steps;
    queue.push({ x: prev.x + (x - prev.x) * f, y: prev.y + (y - prev.y) * f, vx, vy });
  }
  // Keep only the newest strokes if frames stall.
  if (queue.length > MAX_SPLATS) queue.splice(0, queue.length - MAX_SPLATS);
  lastSplat = t;
}

/** The pointer left the window: the next move starts a new stroke. */
export function breakStroke(): void {
  last = null;
}

/** Called once per frame by the simulation: hands over and clears the queue. */
export function drainSplats(): Splat[] {
  return queue.splice(0, queue.length);
}

/** Seconds a stroke keeps moving the fluid after the last splat. */
export const SETTLE_SECONDS = 1.6;

/** True while the fluid may still be moving (the simulation can sleep otherwise). */
export function fluidAwake(now: number): boolean {
  return queue.length > 0 || now - lastSplat < SETTLE_SECONDS;
}

/** Test helper. */
export function resetFluid(): void {
  queue.length = 0;
  last = null;
  lastSplat = -Infinity;
}
