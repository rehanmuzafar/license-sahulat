/**
 * Shared mutable state between the DOM and the WebGL scene.
 *
 * Read every frame by the scene. Routing it through React state would
 * re-render the tree sixty times a second, so it lives in plain objects that
 * one owner writes and anyone reads. Ported from the OFFCON platform frontend.
 */

export interface Vec2 {
  x: number;
  y: number;
}

/** Written by usePointerTracker. */
export const pointer: { raw: Vec2; smooth: Vec2; active: boolean; energy: number } = {
  /** Raw, normalised to -1..1 with the origin at the viewport centre. */
  raw: { x: 0, y: 0 },
  /** Critically damped follow of `raw`; this is what the scene uses. */
  smooth: { x: 0, y: 0 },
  /** True once a real pointer has moved (stops the idle drift). */
  active: false,
  /**
   * How much the pointer is moving right now, 0..1: rises with speed and
   * decays over about a second. Drives the glass smear, so a flick swirls the
   * refraction and stillness lets it settle.
   */
  energy: 0,
};

/** Written by the glass skull each frame; read by the HUD. */
export const heroTelemetry = {
  quaternion: [0, 0, 0, 1] as [number, number, number, number],
  /** Frames per second over the last half second. */
  fps: 0,
};

/** Frame-rate independent lerp. `speed` is roughly "per 60 fps frame". */
export function damp(current: number, target: number, speed: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-speed * dt));
}

export function clamp(v: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, v));
}

/** Maps `v` from [inMin, inMax] onto [0, 1], clamped. */
export function range(v: number, inMin: number, inMax: number): number {
  if (inMax === inMin) return 0;
  return clamp((v - inMin) / (inMax - inMin));
}
