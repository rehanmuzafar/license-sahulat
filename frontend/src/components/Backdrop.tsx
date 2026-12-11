import { lazy, Suspense } from "react";
import { SkullGlyph } from "../ui/brand";
import type { SceneKind } from "../ui/motion";

// three.js stays out of the entry chunk: it loads after the page is already usable.
const AmbientScene = lazy(() => import("../ui/immersive").then((m) => ({ default: m.AmbientScene })));

export interface BackdropProps {
  mode: "scroll" | "ambient";
  words: readonly string[];
  scenes: readonly SceneKind[];
  skull?: boolean;
  anchor?: [number, number, number];
}

/**
 * The OFFCON immersive scene: LED wall, matrix, dust, fluid pointer trail and the
 * glass skull. Mounted ONCE for the whole app (browsers cap WebGL contexts), and
 * re-configured per page. Falls back to the flat skull glyph when WebGL2 is
 * missing, motion is reduced or the machine is too slow.
 */
export function Backdrop({ mode, words, scenes, skull = true, anchor }: BackdropProps) {
  const glyph = (
    <SkullGlyph className="pointer-events-none fixed right-[8vw] top-1/2 -z-10 h-[40vh] -translate-y-1/2 text-slate" />
  );
  return (
    <Suspense fallback={glyph}>
      <AmbientScene
        fallback={glyph}
        mode={mode}
        words={words}
        scenes={scenes}
        skull={skull}
        faceForward={mode === "scroll"}
        trailGain={mode === "scroll" ? 1 : 0.6}
        {...(anchor ? { anchor } : {})}
      />
    </Suspense>
  );
}
