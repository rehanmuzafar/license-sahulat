import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import { stage } from "../motion/stage";
import { pointer } from "../motion/telemetry";

/**
 * Sparse motes drifting through the volume. Their only job is depth: without
 * something between camera and backdrop, pointer movement reads as a flat image.
 */
const COUNT = 420;

const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform vec2 uPointer;
  uniform float uPixelRatio;
  attribute float aScale;
  attribute float aSpeed;
  attribute float aPhase;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y = mod(p.y + uTime * aSpeed * 0.12, 14.0) - 7.0;
    p.x += sin(uTime * 0.3 * aSpeed + aPhase) * 0.28;
    float depth = (p.z + 6.0) / 8.0;
    p.xy += uPointer * (0.35 + depth * 0.9);
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = aScale * uPixelRatio * (60.0 / -mv.z);
    vAlpha = smoothstep(0.0, 3.0, -mv.z) * (1.0 - smoothstep(9.0, 16.0, -mv.z));
  }
`;

const fragmentShader = /* glsl */ `
  precision mediump float;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    float a = 1.0 - smoothstep(0.18, 0.5, d);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vec3(0.86, 0.87, 0.95), a * vAlpha * 0.32);
  }
`;

/** Small seeded PRNG (mulberry32): deterministic, so rendering stays pure. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function DustField() {
  const material = useRef<THREE.ShaderMaterial>(null);

  const geometry = useMemo(() => {
    const rand = seeded(0x0ffc0);
    const g = new THREE.BufferGeometry();
    const positions = new Float32Array(COUNT * 3);
    const scales = new Float32Array(COUNT);
    const speeds = new Float32Array(COUNT);
    const phases = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      positions[i * 3] = (rand() - 0.5) * 18;
      positions[i * 3 + 1] = (rand() - 0.5) * 14;
      positions[i * 3 + 2] = -6 + rand() * 8;
      scales[i] = 0.4 + rand() * 1.1;
      speeds[i] = 0.4 + rand() * 1.6;
      phases[i] = rand() * Math.PI * 2;
    }
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    g.setAttribute("aScale", new THREE.BufferAttribute(scales, 1));
    g.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
    g.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    return g;
  }, []);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uPointer: { value: new THREE.Vector2() },
      uPixelRatio: { value: 1 },
    }),
    [],
  );

  useFrame(({ gl }, dt) => {
    // three keeps the object passed as `uniforms`; the cast restores its shape.
    const u = material.current?.uniforms as typeof uniforms | undefined;
    if (!u) return;
    u.uTime.value += dt;
    u.uPointer.value.set(pointer.smooth.x, pointer.smooth.y);
    u.uPixelRatio.value = gl.getPixelRatio() * (1 - stage.paper);
  });

  return (
    <points geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={material}
        uniforms={uniforms}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}
