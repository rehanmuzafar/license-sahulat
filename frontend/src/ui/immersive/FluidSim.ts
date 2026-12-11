import * as THREE from "three";
import type { Splat } from "../motion/fluid";

/**
 * A small grid fluid simulation on the GPU (the textbook "stable fluids"
 * scheme: splat, vorticity, pressure projection, advection), our own code.
 * It drives the liquid trail: the velocity field it keeps is what bends the
 * picture behind the pointer, swirls at the head of a stroke and settles
 * within about a second.
 *
 * Velocity is stored in grid cells per second, so the grid formulas need no
 * aspect handling; splats arrive in screen heights per second and are scaled
 * by the grid height.
 */

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// Neighbour samples shared by the grid passes.
const neighbours = /* glsl */ `
  uniform vec2 uTexel;
  varying vec2 vUv;
  vec2 L() { return vUv - vec2(uTexel.x, 0.0); }
  vec2 R() { return vUv + vec2(uTexel.x, 0.0); }
  vec2 T() { return vUv + vec2(0.0, uTexel.y); }
  vec2 B() { return vUv - vec2(0.0, uTexel.y); }
`;

const splatFrag = /* glsl */ `
  uniform sampler2D uTarget;
  uniform vec2 uPoint;
  uniform vec2 uForce;
  uniform float uRadius2;
  uniform float uAspect;
  varying vec2 vUv;
  void main() {
    vec2 p = vUv - uPoint;
    p.x *= uAspect;
    float g = exp(-dot(p, p) / uRadius2);
    gl_FragColor = vec4(texture2D(uTarget, vUv).xy + uForce * g, 0.0, 1.0);
  }
`;

const curlFrag = /* glsl */ `
  uniform sampler2D uVelocity;
  ${neighbours}
  void main() {
    float l = texture2D(uVelocity, L()).y;
    float r = texture2D(uVelocity, R()).y;
    float t = texture2D(uVelocity, T()).x;
    float b = texture2D(uVelocity, B()).x;
    gl_FragColor = vec4(0.5 * (r - l - t + b), 0.0, 0.0, 1.0);
  }
`;

const vorticityFrag = /* glsl */ `
  uniform sampler2D uVelocity;
  uniform sampler2D uCurl;
  uniform float uStrength;
  uniform float uDt;
  ${neighbours}
  void main() {
    float l = texture2D(uCurl, L()).x;
    float r = texture2D(uCurl, R()).x;
    float t = texture2D(uCurl, T()).x;
    float b = texture2D(uCurl, B()).x;
    float c = texture2D(uCurl, vUv).x;
    vec2 f = 0.5 * vec2(abs(t) - abs(b), abs(r) - abs(l));
    f /= length(f) + 1e-4;
    f *= uStrength * c;
    f.y *= -1.0;
    gl_FragColor = vec4(texture2D(uVelocity, vUv).xy + f * uDt, 0.0, 1.0);
  }
`;

const divergenceFrag = /* glsl */ `
  uniform sampler2D uVelocity;
  ${neighbours}
  void main() {
    float l = texture2D(uVelocity, L()).x;
    float r = texture2D(uVelocity, R()).x;
    float t = texture2D(uVelocity, T()).y;
    float b = texture2D(uVelocity, B()).y;
    vec2 c = texture2D(uVelocity, vUv).xy;
    // Solid walls at the screen edges.
    if (L().x < 0.0) l = -c.x;
    if (R().x > 1.0) r = -c.x;
    if (T().y > 1.0) t = -c.y;
    if (B().y < 0.0) b = -c.y;
    gl_FragColor = vec4(0.5 * (r - l + t - b), 0.0, 0.0, 1.0);
  }
`;

const scaleFrag = /* glsl */ `
  uniform sampler2D uTarget;
  uniform float uValue;
  varying vec2 vUv;
  void main() { gl_FragColor = vec4(texture2D(uTarget, vUv).xy * uValue, 0.0, 1.0); }
`;

const jacobiFrag = /* glsl */ `
  uniform sampler2D uPressure;
  uniform sampler2D uDivergence;
  ${neighbours}
  void main() {
    float l = texture2D(uPressure, L()).x;
    float r = texture2D(uPressure, R()).x;
    float t = texture2D(uPressure, T()).x;
    float b = texture2D(uPressure, B()).x;
    float d = texture2D(uDivergence, vUv).x;
    gl_FragColor = vec4((l + r + b + t - d) * 0.25, 0.0, 0.0, 1.0);
  }
`;

const gradientFrag = /* glsl */ `
  uniform sampler2D uPressure;
  uniform sampler2D uVelocity;
  ${neighbours}
  void main() {
    float l = texture2D(uPressure, L()).x;
    float r = texture2D(uPressure, R()).x;
    float t = texture2D(uPressure, T()).x;
    float b = texture2D(uPressure, B()).x;
    vec2 v = texture2D(uVelocity, vUv).xy - vec2(r - l, t - b);
    gl_FragColor = vec4(v, 0.0, 1.0);
  }
`;

const advectFrag = /* glsl */ `
  uniform sampler2D uVelocity;
  uniform vec2 uTexel;
  uniform float uDt;
  uniform float uKeep;
  varying vec2 vUv;
  void main() {
    vec2 from = vUv - uDt * texture2D(uVelocity, vUv).xy * uTexel;
    gl_FragColor = vec4(texture2D(uVelocity, from).xy * uKeep, 0.0, 1.0);
  }
`;

/** Tuning, chosen against a 60 fps reference recording. */
export const FLUID = {
  /** Grid cells along the screen height. */
  gridHeight: 128,
  /** Jacobi iterations of the pressure solve. */
  pressureIterations: 6,
  /** Pressure kept between frames (warm start of the solve). */
  pressureKeep: 0.8,
  /** Seconds for the velocity to fall to 1/e: the trail is gone in ~0.8 s. */
  fadeSeconds: 0.36,
  /** Vortex strength: the swirl at the head of a stroke. */
  curl: 6,
  /** Splat force per unit of pointer speed. */
  force: 1.0,
} as const;

interface Pass {
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
}

function target(w: number, h: number, type: THREE.TextureDataType): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(w, h, {
    type,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

class PingPong {
  read: THREE.WebGLRenderTarget;
  write: THREE.WebGLRenderTarget;
  constructor(w: number, h: number, type: THREE.TextureDataType) {
    this.read = target(w, h, type);
    this.write = target(w, h, type);
  }
  swap(): void {
    [this.read, this.write] = [this.write, this.read];
  }
  setSize(w: number, h: number): void {
    this.read.setSize(w, h);
    this.write.setSize(w, h);
  }
  dispose(): void {
    this.read.dispose();
    this.write.dispose();
  }
}

export class FluidSim {
  readonly velocity: PingPong;
  private readonly pressure: PingPong;
  private readonly divergence: THREE.WebGLRenderTarget;
  private readonly curl: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly passes: Record<string, Pass> = {};
  /** Size of one grid cell in uv units (read by the composite pass). */
  readonly texel = new THREE.Vector2();
  private width = 1;
  private height = 1;
  private aspect = 1;

  constructor(aspect: number) {
    // Half floats are enough for velocities and filter linearly on WebGL2.
    const type = THREE.HalfFloatType;
    this.aspect = aspect;
    this.height = FLUID.gridHeight;
    this.width = Math.max(1, Math.round(FLUID.gridHeight * aspect));
    this.texel.set(1 / this.width, 1 / this.height);
    this.velocity = new PingPong(this.width, this.height, type);
    this.pressure = new PingPong(this.width, this.height, type);
    this.divergence = target(this.width, this.height, type);
    this.curl = target(this.width, this.height, type);
    const make = (
      name: string,
      fragmentShader: string,
      uniforms: Record<string, THREE.IUniform>,
    ): void => {
      const material = new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader,
        uniforms: { uTexel: { value: this.texel }, ...uniforms },
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      this.passes[name] = { material, mesh };
    };
    make("splat", splatFrag, {
      uTarget: { value: null },
      uPoint: { value: new THREE.Vector2() },
      uForce: { value: new THREE.Vector2() },
      uRadius2: { value: 0 },
      uAspect: { value: aspect },
    });
    make("curl", curlFrag, { uVelocity: { value: null } });
    make("vorticity", vorticityFrag, {
      uVelocity: { value: null },
      uCurl: { value: null },
      uStrength: { value: FLUID.curl },
      uDt: { value: 0 },
    });
    make("divergence", divergenceFrag, { uVelocity: { value: null } });
    make("scale", scaleFrag, { uTarget: { value: null }, uValue: { value: 1 } });
    make("jacobi", jacobiFrag, { uPressure: { value: null }, uDivergence: { value: null } });
    make("gradient", gradientFrag, { uPressure: { value: null }, uVelocity: { value: null } });
    make("advect", advectFrag, {
      uVelocity: { value: null },
      uDt: { value: 0 },
      uKeep: { value: 1 },
    });
  }

  /** The grid keeps its height in cells; only the width follows the aspect. */
  resize(aspect: number): void {
    if (Math.abs(aspect - this.aspect) < 1e-3) return;
    this.aspect = aspect;
    this.width = Math.max(1, Math.round(FLUID.gridHeight * aspect));
    this.texel.set(1 / this.width, 1 / this.height);
    this.velocity.setSize(this.width, this.height);
    this.pressure.setSize(this.width, this.height);
    this.divergence.setSize(this.width, this.height);
    this.curl.setSize(this.width, this.height);
    this.u("splat", "uAspect").value = aspect;
  }

  /** A pass's uniform; a typo is a programming error, so it throws. */
  private u(name: string, key: string): THREE.IUniform {
    const uni = this.passes[name]?.material.uniforms[key];
    if (!uni) throw new Error(`fluid: no uniform ${name}.${key}`);
    return uni;
  }

  private run(gl: THREE.WebGLRenderer, name: string, out: THREE.WebGLRenderTarget): void {
    const p = this.passes[name];
    if (!p) return;
    this.scene.clear();
    this.scene.add(p.mesh);
    gl.setRenderTarget(out);
    gl.render(this.scene, this.camera);
  }

  /** One simulation step; leaves the render target unset (null). */
  step(gl: THREE.WebGLRenderer, dt: number, splats: readonly Splat[], radius: number): void {
    const autoClear = gl.autoClear;
    gl.autoClear = false;
    const v = this.velocity;

    this.u("splat", "uRadius2").value = radius * radius;
    const point = this.u("splat", "uPoint").value as THREE.Vector2;
    const force = this.u("splat", "uForce").value as THREE.Vector2;
    for (const sp of splats) {
      this.u("splat", "uTarget").value = v.read.texture;
      point.set(sp.x, sp.y);
      // Screen heights per second → grid cells per second.
      force.set(sp.vx * this.height * FLUID.force, sp.vy * this.height * FLUID.force);
      this.run(gl, "splat", v.write);
      v.swap();
    }

    this.u("curl", "uVelocity").value = v.read.texture;
    this.run(gl, "curl", this.curl);
    this.u("vorticity", "uVelocity").value = v.read.texture;
    this.u("vorticity", "uCurl").value = this.curl.texture;
    this.u("vorticity", "uDt").value = dt;
    this.run(gl, "vorticity", v.write);
    v.swap();

    this.u("divergence", "uVelocity").value = v.read.texture;
    this.run(gl, "divergence", this.divergence);

    this.u("scale", "uTarget").value = this.pressure.read.texture;
    this.u("scale", "uValue").value = FLUID.pressureKeep;
    this.run(gl, "scale", this.pressure.write);
    this.pressure.swap();

    this.u("jacobi", "uDivergence").value = this.divergence.texture;
    for (let i = 0; i < FLUID.pressureIterations; i++) {
      this.u("jacobi", "uPressure").value = this.pressure.read.texture;
      this.run(gl, "jacobi", this.pressure.write);
      this.pressure.swap();
    }

    this.u("gradient", "uPressure").value = this.pressure.read.texture;
    this.u("gradient", "uVelocity").value = v.read.texture;
    this.run(gl, "gradient", v.write);
    v.swap();

    this.u("advect", "uVelocity").value = v.read.texture;
    this.u("advect", "uDt").value = dt;
    this.u("advect", "uKeep").value = Math.exp(-dt / FLUID.fadeSeconds);
    this.run(gl, "advect", v.write);
    v.swap();

    gl.setRenderTarget(null);
    gl.autoClear = autoClear;
  }

  /** Clears the field (after it has settled, so no residue lingers). */
  clear(gl: THREE.WebGLRenderer): void {
    const color = new THREE.Color();
    gl.getClearColor(color);
    const alpha = gl.getClearAlpha();
    gl.setClearColor(0x000000, 0);
    for (const t of [
      this.velocity.read,
      this.velocity.write,
      this.pressure.read,
      this.pressure.write,
    ]) {
      gl.setRenderTarget(t);
      gl.clear(true, false, false);
    }
    gl.setRenderTarget(null);
    gl.setClearColor(color, alpha);
  }

  dispose(): void {
    this.velocity.dispose();
    this.pressure.dispose();
    this.divergence.dispose();
    this.curl.dispose();
    this.geometry.dispose();
    for (const p of Object.values(this.passes)) p.material.dispose();
  }
}
