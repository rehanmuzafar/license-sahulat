import { useFrame } from "@react-three/fiber";
import { advanceNeon } from "../motion/palette";
import { scroll } from "../motion/scroll";
import { updateStage, type SceneKind } from "../motion/stage";

/** Longest palette step per frame, so a refocused tab does not jump colours. */
const MAX_STEP = 1 / 20;

/**
 * Advances shared values once per frame before any material reads them
 * (negative priority runs first), so every shader sees the same frame.
 */
export function SceneDrivers({ scenes }: { scenes: readonly SceneKind[] }) {
  useFrame((_, dt) => {
    advanceNeon(Math.min(dt, MAX_STEP));
    updateStage(scroll.progress, scenes);
  }, -1);
  return null;
}
