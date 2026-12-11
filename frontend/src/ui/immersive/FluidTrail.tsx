import { useFBO } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { drainSplats, fluidAwake, SPLAT_RADIUS } from "../motion/fluid";
import { neon } from "../motion/palette";
import { FluidSim } from "./FluidSim";

/**
 * The pointer effect: a liquid trail. Moving the pointer pushes a small fluid
 * simulation; the whole picture (wall, glass skull, glyphs) is pulled along
 * its velocity, so the grid bends into ripples behind the pointer, a swirl
 * forms at the head of a fast stroke, colours split slightly where the fluid
 * moves fastest and a cyan-to-scene-colour tint rides on the stroke. It
 * settles in under a second. Our own implementation of the feel of the
 * alche.studio hero (reference recording, 2026-12-10).
 *
 * Like the previous blur pass it takes over the render (useFrame priority 1):
 * the scene goes into a multisampled target and a quad draws it displaced.
 */

/** Tuning, chosen against the reference recording. */
const LOOK = {
  /** Seconds of travel: the picture moves by velocity × this. */
  displace: 0.012,
  /** Extra red/blue offset as a fraction of the displacement. */
  split: 0.35,
  /** Speed (cells/s) at which the tint and split are full. */
  fullSpeed: 420,
  /** Strength of the additive tint. */
  tint: 0.12,
};

const vertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uScene;
  uniform sampler2D uVelocity;
  uniform vec2 uTexel;
  uniform float uLive;
  uniform float uGain;
  uniform float uDisplace;
  uniform float uSplit;
  uniform float uFullSpeed;
  uniform float uTint;
  uniform vec3 uHead;
  uniform vec3 uBody;
  varying vec2 vUv;

  void main() {
    if (uLive < 0.5) {
      gl_FragColor = texture2D(uScene, vUv);
    } else {
      vec2 v = texture2D(uVelocity, vUv).xy * uGain;
      float speed = length(v);
      float k = smoothstep(0.0, uFullSpeed, speed);
      // Pull the picture along the flow (uv offset in screen units).
      vec2 off = v * uTexel * uDisplace;
      vec2 uv = vUv - off;
      vec2 fringe = off * uSplit * k;
      vec3 col = vec3(
        texture2D(uScene, uv - fringe).r,
        texture2D(uScene, uv).g,
        texture2D(uScene, uv + fringe).b
      );
      // Cyan where the stroke is fast (its head), the scene colour behind.
      vec3 tint = mix(uBody, uHead, smoothstep(0.35, 1.0, k));
      col += tint * uTint * k * k;
      gl_FragColor = vec4(col, 1.0);
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface Post {
  sim: FluidSim;
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  material: THREE.ShaderMaterial;
  geometry: THREE.PlaneGeometry;
  asleep: boolean;
}

function createPost(aspect: number): Post {
  const sim = new FluidSim(aspect);
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uScene: { value: null },
      uVelocity: { value: null },
      uTexel: { value: new THREE.Vector2(1, 1) },
      uLive: { value: 0 },
      uGain: { value: 1 },
      uDisplace: { value: LOOK.displace },
      uSplit: { value: LOOK.split },
      uFullSpeed: { value: LOOK.fullSpeed },
      uTint: { value: LOOK.tint },
      uHead: { value: new THREE.Color(0.13, 0.83, 0.93) },
      uBody: { value: new THREE.Color() },
    },
    vertexShader,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
  });
  const geometry = new THREE.PlaneGeometry(2, 2);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  return {
    sim,
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    material,
    geometry,
    asleep: true,
  };
}

export function FluidTrail({ gain = 1 }: { gain?: number }) {
  const target = useFBO({ samples: 4 });
  const post = useRef<Post | null>(null);

  useEffect(
    () => () => {
      const p = post.current;
      if (!p) return;
      p.sim.dispose();
      p.material.dispose();
      p.geometry.dispose();
      post.current = null;
    },
    [],
  );

  useFrame(({ gl, scene, camera, size }, delta) => {
    const aspect = size.width / Math.max(1, size.height);
    post.current ??= createPost(aspect);
    const p = post.current;
    p.sim.resize(aspect);

    gl.setRenderTarget(target);
    gl.render(scene, camera);
    gl.setRenderTarget(null);

    // The simulation only runs while a stroke is alive; then it is cleared
    // once, so the picture is exact again at rest (and the GPU idles).
    const awake = gain > 0 && fluidAwake(performance.now() / 1000);
    if (awake) {
      p.sim.step(gl, Math.min(delta, 1 / 30), drainSplats(), SPLAT_RADIUS);
      p.asleep = false;
    } else {
      drainSplats();
      if (!p.asleep) {
        p.sim.clear(gl);
        p.asleep = true;
      }
    }

    const u = p.material.uniforms as Record<string, THREE.IUniform>;
    const set = (k: string, v: unknown): void => {
      const uni = u[k];
      if (uni) uni.value = v;
    };
    set("uScene", target.texture);
    set("uVelocity", p.sim.velocity.read.texture);
    (u.uTexel?.value as THREE.Vector2 | undefined)?.copy(p.sim.texel);
    set("uLive", awake ? 1 : 0);
    set("uGain", gain);
    (u.uBody?.value as THREE.Color | undefined)?.setRGB(neon.lead[0], neon.lead[1], neon.lead[2]);
    gl.render(p.scene, p.camera);
  }, 1);

  return null;
}
