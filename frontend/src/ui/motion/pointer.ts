import { useEffect } from "react";
import { breakStroke, pushPointer } from "./fluid";
import { damp, pointer } from "./telemetry";

/**
 * Single global pointer listener. Writes the raw normalised position on each
 * event and damps it on rAF, so the scene gets a smooth signal even though
 * pointermove fires irregularly. Before the first real movement the smoothed
 * value drifts on a slow Lissajous path so the scene is alive on load. Each
 * move also pushes the liquid trail (motion/fluid.ts), at the raw position so
 * the stroke follows the exact path the pointer took.
 */
export function usePointerTracker(): void {
  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const nx = e.clientX / window.innerWidth;
      const ny = e.clientY / window.innerHeight;
      pointer.raw.x = nx * 2 - 1;
      pointer.raw.y = -(ny * 2 - 1);
      pointer.active = true;
      pushPointer(
        nx,
        1 - ny,
        performance.now() / 1000,
        window.innerWidth / Math.max(1, window.innerHeight),
      );
    };
    const onLeave = (): void => {
      pointer.raw.x = 0;
      pointer.raw.y = 0;
      breakStroke();
    };

    let frame = 0;
    let last = performance.now();
    const loop = (now: number): void => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!pointer.active) {
        const t = now / 1000;
        pointer.raw.x = Math.sin(t * 0.24) * 0.35;
        pointer.raw.y = Math.cos(t * 0.19) * 0.22;
      }
      const px = pointer.smooth.x;
      const py = pointer.smooth.y;
      pointer.smooth.x = damp(pointer.smooth.x, pointer.raw.x, 4.5, dt);
      pointer.smooth.y = damp(pointer.smooth.y, pointer.raw.y, 4.5, dt);
      // Speed in viewport-widths per second; the idle drift never excites it.
      const speed =
        pointer.active && dt > 0
          ? Math.hypot(pointer.smooth.x - px, pointer.smooth.y - py) / dt
          : 0;
      const target = Math.min(1, speed * 0.6);
      // Rise fast, fall slowly: the smear should outlive the gesture a little.
      pointer.energy = damp(pointer.energy, target, target > pointer.energy ? 8 : 1.6, dt);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", onLeave);
    };
  }, []);
}
