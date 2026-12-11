/**
 * Whether the immersive scene may run on this machine. The same gate as the
 * OFFCON platform: no WebGL2, reduced motion, or two or fewer cores, and the
 * scene is replaced by the static skull glyph.
 */

export interface DeviceTraits {
  webgl2: boolean;
  reducedMotion: boolean;
  /** navigator.hardwareConcurrency; undefined when the browser hides it. */
  cores: number | undefined;
}

export function canRunScene(t: DeviceTraits): boolean {
  if (!t.webgl2 || t.reducedMotion) return false;
  return t.cores === undefined || t.cores > 2;
}

/** Reads the traits from the browser. */
export function readDeviceTraits(): DeviceTraits {
  const probe = document.createElement("canvas");
  return {
    webgl2: probe.getContext("webgl2") !== null,
    // No matchMedia (old engines, test DOMs): assume reduced motion, stay static.
    reducedMotion:
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    cores:
      typeof navigator.hardwareConcurrency === "number" ? navigator.hardwareConcurrency : undefined,
  };
}

/**
 * Low-frame-rate guard: after a warm-up, if the average over the sample window
 * stays below `minFps`, the scene should step down to the static glyph.
 */
export function isTooSlow(frames: number, seconds: number, minFps = 28): boolean {
  if (seconds <= 0) return false;
  return frames / seconds < minFps;
}
