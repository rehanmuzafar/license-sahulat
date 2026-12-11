import { AdaptiveDpr } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Suspense, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { canRunScene, isTooSlow, readDeviceTraits } from "../motion/capability";
import { usePointerTracker } from "../motion/pointer";
import type { SceneKind } from "../motion/stage";
import { FluidTrail } from "./FluidTrail";
import { DataBackdrop } from "./DataBackdrop";
import { DustField } from "./DustField";
import { GlassSkull, type SkullMode } from "./GlassSkull";
import { LedWall } from "./LedWall";
import { Lighting } from "./Lighting";
import { Rig } from "./Rig";
import { SceneDrivers } from "./SceneDrivers";

const DEFAULT_SCENES: readonly SceneKind[] = ["wall"];

/** Seconds ignored while shaders compile, then the sample window. */
const WARMUP_S = 2;
const SAMPLE_S = 3;
/** Frames longer than this come from throttling (tab switch, occlusion). */
const THROTTLED_S = 0.25;

/** Steps the scene down to the fallback if the frame rate stays low. */
function FpsGuard({ onTooSlow }: { onTooSlow: () => void }) {
  const state = useRef({ t: 0, frames: 0, sampled: 0, done: false });
  useFrame((_, dt) => {
    const s = state.current;
    if (s.done) return;
    // A hidden or occluded window is throttled by the browser, not slow: frames
    // longer than THROTTLED_S say nothing about this machine, so skip them.
    if (dt > THROTTLED_S || document.visibilityState !== "visible") return;
    s.t += dt;
    if (s.t < WARMUP_S) return;
    s.frames += 1;
    s.sampled += dt;
    if (s.sampled >= SAMPLE_S) {
      s.done = true;
      if (isTooSlow(s.frames, s.sampled)) onTooSlow();
    }
  });
  return null;
}

/**
 * The immersive backdrop for non-exam surfaces (D-028): a curved LED wall with
 * the pointer's liquid trail, the matrix, dust parallax and, optionally, the glass skull. Renders
 * `fallback` instead when WebGL2 is missing, reduced motion is on, the machine
 * is weak, or the frame rate stays low.
 */
export function AmbientScene({
  fallback = null,
  anchor,
  skull = true,
  faceForward = true,
  trailGain = 1,
  matrix = true,
  mode = "ambient",
  words,
  scenes = DEFAULT_SCENES,
}: {
  fallback?: ReactNode;
  anchor?: [number, number, number];
  skull?: boolean;
  faceForward?: boolean;
  /** Strength of the pointer's liquid trail, 0..1. */
  trailGain?: number;
  /** The glyph field behind the skull, which the glass refracts. */
  matrix?: boolean;
  /** `scroll` ties the skull to the page's scroll timeline. */
  mode?: SkullMode;
  /** Words on the LED wall, one per scroll section. */
  words?: readonly string[];
  /** Backdrop scene per scroll section (motion/stage.ts). */
  scenes?: readonly SceneKind[];
}) {
  // Client-only app (no SSR), so the browser can be probed while initialising.
  const [enabled, setEnabled] = useState(() => canRunScene(readDeviceTraits()));
  usePointerTracker();

  if (!enabled) return <>{fallback}</>;

  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10">
      <Canvas
        dpr={[1, 1.35]}
        // The blur pass renders into a multisampled target and draws the frame
        // itself, so the default framebuffer needs neither AA nor alpha.
        gl={{ antialias: false, alpha: false, powerPreference: "high-performance", stencil: false }}
        camera={{ position: [0, 0, 6.4], fov: 38, near: 0.1, far: 60 }}
        performance={{ min: 0.4 }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 0.95;
          // Opaque: the blur pass draws the whole frame. Same colour as the page.
          gl.setClearColor("#050508", 1);
        }}
      >
        <SceneDrivers scenes={scenes} />
        <Suspense fallback={null}>
          <Lighting />
          {matrix && <DataBackdrop behind={anchor ? [anchor[0], anchor[1]] : [0, 0]} />}
          <LedWall {...(words ? { words } : {})} />
          <DustField />
          {skull && (
            <GlassSkull {...(anchor ? { anchor } : {})} faceForward={faceForward} mode={mode} />
          )}
        </Suspense>
        <Rig />
        <FluidTrail gain={trailGain} />
        <FpsGuard
          onTooSlow={() => {
            setEnabled(false);
          }}
        />
        <AdaptiveDpr pixelated={false} />
      </Canvas>
    </div>
  );
}
