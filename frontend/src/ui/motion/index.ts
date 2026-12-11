// Light, WebGL-free motion state. Safe to import from any app.
export { canRunScene, isTooSlow, readDeviceTraits, type DeviceTraits } from "./capability";
export { usePointerTracker } from "./pointer";
export { DENIED_MS, playDenied, reaction, type Reaction } from "./reaction";
export {
  onSignInPhase,
  phaseAt,
  PHASE_MS,
  playSignIn,
  resetSignIn,
  TOTAL_MS,
  transition,
  type TransitionPhase,
} from "./transition";
export { scroll, useSmoothScroll } from "./scroll";
export { SCENE_KINDS, stage, updateStage, type SceneKind } from "./stage";
