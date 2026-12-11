/**
 * Which backdrop scene is showing, from the scroll position. One scene per
 * page section; between sections the two neighbours crossfade in the middle
 * third of the scroll distance. Read by the wall, the skull and the DOM.
 */

export const SCENE_KINDS = ["wall", "network", "seats", "paper", "chain"] as const;
export type SceneKind = (typeof SCENE_KINDS)[number];

export const stage = {
  /** Scene index of the section being left, and of the one being entered. */
  a: 0,
  b: 0,
  /** 0 → only `a` shows, 1 → only `b` shows. */
  mix: 0,
  /** How much of the frame is the light paper scene, 0..1. */
  paper: 0,
};

/** Maps scroll progress onto `stage` for a page whose sections show `scenes`. */
export function updateStage(progress: number, scenes: readonly SceneKind[]): void {
  const n = scenes.length;
  const pos = Math.min(1, Math.max(0, progress)) * Math.max(0, n - 1);
  const i = Math.min(Math.max(0, n - 1), Math.floor(pos));
  const f = pos - i;
  const t = Math.min(1, Math.max(0, (f - 1 / 3) * 3));
  const mix = t * t * (3 - 2 * t);
  const kindA = scenes[i] ?? "wall";
  const kindB = scenes[Math.min(n - 1, i + 1)] ?? kindA;
  stage.a = SCENE_KINDS.indexOf(kindA);
  stage.b = SCENE_KINDS.indexOf(kindB);
  stage.mix = mix;
  stage.paper = (kindA === "paper" ? 1 - mix : 0) + (kindB === "paper" ? mix : 0);
}
