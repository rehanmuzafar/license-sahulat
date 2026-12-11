import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { neon } from "../motion/palette";
import { scroll } from "../motion/scroll";
import { stage } from "../motion/stage";
import { pointer } from "../motion/telemetry";
import { NOISE } from "./glsl";

/**
 * The backdrop: a curved LED video wall, like a security operations centre
 * (inspired by alche.studio's LED wall; content and code are ours).
 *
 * - Panels with dark seams, crosshairs at the corners and slightly different
 *   brightness per panel; inside each panel a mask of round LEDs, and content
 *   sampled once per LED, so everything reads as a dot matrix.
 * - One scene per scroll section (motion/stage.ts), crossfaded:
 *   0 wall     the wordmark, matrix rain and drifting bands
 *   1 network  the edge in the middle, lab PCs around it; packets only flow to
 *              the edge and PC-to-PC links blink a red cross
 *   2 seats    a lab's seat map lighting up, a few seats pulsing alerts, and a
 *              seven-segment exam timer
 *   3 paper    the wall gives way to light graph paper with a curved leading
 *              edge (the skull turns into a wireframe meanwhile)
 *   4 chain    signed blocks linked by their previous hash, sliding along
 * - The pointer adds a soft lamp; its blur trail is a separate full-frame pass.
 */

const vertexShader = /* glsl */ `
  uniform float uBend;
  varying vec2 vUv;
  varying float vDepth;
  void main() {
    vUv = uv;
    vec3 p = position;
    vec2 c = uv * 2.0 - 1.0;
    p.z -= ((c.x * c.x) + (c.y * c.y) * 0.55) * uBend;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

const fragmentShader = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform vec2  uPointer;
  uniform vec3  uNeonLead;
  uniform float uIntensity;
  uniform vec2  uResolution;
  uniform sampler2D uWordA;
  uniform sampler2D uWordB;
  uniform float uWordMix;
  uniform float uWordReady;
  uniform float uDriftA;
  uniform float uDriftB;
  uniform int   uSceneA;
  uniform int   uSceneB;
  uniform float uSceneMix;
  uniform float uPaper;
  uniform float uDigits[6];
  varying vec2 vUv;
  varying float vDepth;

  ${NOISE}

  const vec2 PANELS = vec2(14.0, 8.0);
  const float LEDS = 56.0;
  const vec3 ALARM = vec3(1.0, 0.36, 0.48);
  // Wall uv is 52 x 30 world units; this makes distances round in uv space.
  const vec2 ROUND = vec2(52.0 / 30.0, 1.0);

  float segDist(vec2 p, vec2 a, vec2 b) {
    vec2 pa = (p - a) * ROUND;
    vec2 ba = (b - a) * ROUND;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-7), 0.0, 1.0);
    return length(pa - ba * h);
  }

  // A 5x7 glyph inside one LED cell grid; reads as monospace text.
  float glyph(vec2 led, vec2 origin, float seed) {
    vec2 q = led - origin;
    if (q.x < 0.0 || q.y < 0.0 || q.x > 4.5 || q.y > 6.5) return 0.0;
    return step(0.55, hash(floor(q) * 0.37 + seed));
  }

  // ---- scene 0: wordmark backdrop feeds --------------------------------

  float rain(vec2 led) {
    vec2 cell = vec2(6.0, 8.0);
    float col = floor(led.x / cell.x);
    float seed = hash(vec2(col, 11.0));
    float speed = 3.0 + seed * 7.0;
    float y = led.y + uTime * speed;
    vec2 c = vec2(col, floor(y / cell.y));
    vec2 inCell = vec2(mod(led.x, cell.x), mod(y, cell.y));
    if (inCell.x > 4.5 || inCell.y > 6.5) return 0.0;
    float roll = floor(uTime * (0.6 + hash(c + 3.0)) + hash(c) * 9.0);
    float bit = step(0.55, hash(c * 1.7 + floor(inCell) * 0.31 + roll));
    float span = 26.0 + seed * 30.0;
    float head = fract(seed * 7.0 - uTime * speed / (span * cell.y));
    float trail = pow(1.0 - fract(c.y / span - head), 6.0);
    return bit * trail;
  }

  float bands(vec2 s, float seed) {
    float v = fract((s.x * 1.4 + s.y * 0.9) * 9.0 - uTime * (0.025 + seed * 0.03));
    return smoothstep(0.35, 0.5, v) * (1.0 - smoothstep(0.75, 0.9, v));
  }

  vec3 sceneWall(vec2 led, vec2 s, float panelMode) {
    float feed = panelMode < 0.55 ? rain(led) * 0.75 : bands(s, panelMode) * 0.32;
    return vec3(feed);
  }

  // ---- scene 1: network topology ----------------------------------------

  vec3 sceneNetwork(vec2 s) {
    vec2 centre = vec2(0.5, 0.5);
    // Everything lives within ~0.14 of the centre; skip the loop elsewhere.
    if (length((s - centre) * ROUND) > 0.16) return vec3(0.0);
    float v = 0.0;
    float alarm = 0.0;
    // The edge: a bright square node.
    vec2 de = abs((s - centre) * ROUND);
    v = max(v, step(max(de.x, de.y), 0.016) * (0.85 + 0.15 * sin(uTime * 3.0)));
    for (int i = 0; i < 8; i++) {
      float fi = float(i);
      float ang = fi / 8.0 * 6.2831853 + 0.39;
      vec2 pc = centre + vec2(cos(ang) / ROUND.x, sin(ang)) * 0.12;
      float ang2 = (fi + 1.0) / 8.0 * 6.2831853 + 0.39;
      vec2 next = centre + vec2(cos(ang2) / ROUND.x, sin(ang2)) * 0.12;
      // PC node.
      vec2 dp = abs((s - pc) * ROUND);
      v = max(v, step(max(dp.x, dp.y), 0.009) * 0.8);
      // Link to the edge, with a packet travelling inward.
      float dl = segDist(s, pc, centre);
      v = max(v, (1.0 - smoothstep(0.0012, 0.0028, dl)) * 0.32);
      float t = fract(uTime * (0.35 + hash(vec2(fi, 2.0)) * 0.3) + hash(vec2(fi, 5.0)));
      vec2 pk = mix(pc, centre, t);
      v = max(v, (1.0 - smoothstep(0.003, 0.006, length((s - pk) * ROUND))) * 0.95);
      // Peer link, blocked: dim line and a blinking cross at its middle.
      float dpeer = segDist(s, pc, next);
      v = max(v, (1.0 - smoothstep(0.0008, 0.002, dpeer)) * 0.12);
      vec2 mid = (pc + next) * 0.5;
      vec2 q = (s - mid) * ROUND;
      float cross = (1.0 - smoothstep(0.0012, 0.0026, abs(q.x - q.y))) + (1.0 - smoothstep(0.0012, 0.0026, abs(q.x + q.y)));
      cross *= step(max(abs(q.x), abs(q.y)), 0.008);
      float blink = step(0.5, fract(uTime * 0.8 + fi * 0.13));
      alarm = max(alarm, clamp(cross, 0.0, 1.0) * blink);
    }
    return vec3(v) * (1.0 - alarm) + ALARM * alarm * 1.4;
  }

  // ---- scene 2: live seat map with a seven-segment timer ----------------

  float segment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return 1.0 - smoothstep(0.07, 0.11, length(pa - ba * h));
  }

  // p in a 1 x 1.8 box; bits a b c d e f g = 1 2 4 8 16 32 64.
  float digit(vec2 p, int d) {
    int bits = d == 0 ? 63 : d == 1 ? 6 : d == 2 ? 91 : d == 3 ? 79 : d == 4 ? 102 :
               d == 5 ? 109 : d == 6 ? 125 : d == 7 ? 7 : d == 8 ? 127 : 111;
    float v = 0.0;
    if ((bits & 1) != 0) v = max(v, segment(p, vec2(0.15, 1.7), vec2(0.85, 1.7)));
    if ((bits & 2) != 0) v = max(v, segment(p, vec2(0.9, 1.65), vec2(0.9, 0.95)));
    if ((bits & 4) != 0) v = max(v, segment(p, vec2(0.9, 0.85), vec2(0.9, 0.15)));
    if ((bits & 8) != 0) v = max(v, segment(p, vec2(0.15, 0.1), vec2(0.85, 0.1)));
    if ((bits & 16) != 0) v = max(v, segment(p, vec2(0.1, 0.85), vec2(0.1, 0.15)));
    if ((bits & 32) != 0) v = max(v, segment(p, vec2(0.1, 1.65), vec2(0.1, 0.95)));
    if ((bits & 64) != 0) v = max(v, segment(p, vec2(0.15, 0.9), vec2(0.85, 0.9)));
    return v;
  }

  vec3 sceneSeats(vec2 s) {
    float v = 0.0;
    float alarm = 0.0;
    if (abs(s.x - 0.5) * ROUND.x > 0.16 || abs(s.y - 0.48) > 0.09) return vec3(0.0);
    // Two banks of 5 x 4 seats around the centre.
    vec2 origin = vec2(0.5, 0.53);
    for (int bank = 0; bank < 2; bank++) {
      vec2 base = origin + vec2((float(bank) - 0.5) * 0.15, 0.0);
      vec2 g = (s - base) * ROUND / 0.022 + vec2(2.5, 2.0);
      vec2 id = floor(g);
      if (id.x >= 0.0 && id.x < 5.0 && id.y >= 0.0 && id.y < 4.0) {
        vec2 f = fract(g) - 0.5;
        float tile = step(max(abs(f.x), abs(f.y)), 0.34);
        vec2 seat = id + vec2(float(bank) * 5.0, 0.0);
        float h = hash(seat + 3.0);
        // Seats come online one by one and stay on.
        float online = step(h * 6.0, mod(uTime, 14.0));
        float isAlert = step(0.9, hash(seat + 21.0));
        float pulse = 0.5 + 0.5 * sin(uTime * 5.0 + h * 6.0);
        v = max(v, tile * online * (1.0 - isAlert) * 0.85);
        v = max(v, tile * (1.0 - online) * 0.12);
        alarm = max(alarm, tile * online * isAlert * pulse);
      }
    }
    // Timer HH:MM:SS below the seats.
    vec2 t0 = vec2(0.5, 0.405);
    float w = 0.0105;
    vec2 q = (s - t0) * ROUND / w;
    float x = q.x + 4.6;
    float y = q.y + 0.9;
    if (y >= 0.0 && y <= 1.8 && x >= 0.0 && x < 9.2) {
      int slot = int(floor(x / 1.15));
      float lx = mod(x, 1.15);
      if (slot == 2 || slot == 5) {
        float dotc = step(length(vec2(lx - 0.5, y - 0.55)), 0.11) + step(length(vec2(lx - 0.5, y - 1.25)), 0.11);
        v = max(v, dotc * 0.9);
      } else if (lx < 1.0) {
        int di = slot < 2 ? slot : slot < 5 ? slot - 1 : slot - 2;
        float dval = di == 0 ? uDigits[0] : di == 1 ? uDigits[1] : di == 2 ? uDigits[2] : di == 3 ? uDigits[3] : di == 4 ? uDigits[4] : uDigits[5];
        v = max(v, digit(vec2(lx, y), int(dval + 0.5)) * 0.95);
      }
    }
    return vec3(v) * (1.0 - alarm) + ALARM * alarm * 1.3;
  }

  // ---- scene 4: hash chain ------------------------------------------------

  vec3 sceneChain(vec2 led, vec2 s) {
    float v = 0.0;
    float pitch = 0.075;
    float x = s.x - 0.5 + uTime * 0.012;
    float k = floor(x / pitch);
    float lx = (fract(x / pitch) - 0.5) * pitch;
    float ly = s.y - 0.5;
    vec2 q = vec2(lx, ly) * ROUND;
    vec2 halfSize = vec2(0.042, 0.03);
    vec2 d = abs(q) - halfSize;
    float outline = (1.0 - smoothstep(0.0, 0.0022, abs(max(d.x, d.y)))) * step(max(d.x, d.y), 0.003);
    v = max(v, outline * 0.85);
    // Arrow from this block to the next.
    float shaft = step(abs(q.y), 0.0012) * step(halfSize.x, q.x) * step(q.x, pitch * ROUND.x - halfSize.x - 0.004);
    v = max(v, shaft * 0.55);
    // Hash glyphs inside the block, one line, re-rolled per block.
    if (abs(q.x) < halfSize.x - 0.006 && abs(q.y) < halfSize.y - 0.006) {
      vec2 local = led - floor(led / vec2(6.0, 8.0)) * vec2(6.0, 8.0);
      float g = glyph(local, vec2(0.5, 0.5), k * 13.7 + floor(led.x / 6.0) * 1.3 + floor(led.y / 8.0) * 7.1);
      v = max(v, g * (abs(q.y) < 0.01 ? 0.7 : 0.25));
    }
    return vec3(v);
  }

  vec3 sceneColour(int kind, vec2 led, vec2 s, float panelMode) {
    if (kind == 1) return sceneNetwork(s);
    if (kind == 2) return sceneSeats(s);
    if (kind == 4) return sceneChain(led, s);
    if (kind == 3) return vec3(0.0); // paper is composited below
    return sceneWall(led, s, panelMode);
  }

  float sampleWord(sampler2D tex, vec2 uv) {
    float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    return texture2D(tex, uv).r * inside;
  }

  void main() {
    vec2 uv = vUv;
    vec2 pc = uv * PANELS;
    vec2 pid = floor(pc);
    vec2 pf = fract(pc);
    vec2 pw = fwidth(pc);
    float seam = max(
      1.0 - smoothstep(0.0, 3.5 * pw.x, min(pf.x, 1.0 - pf.x)),
      1.0 - smoothstep(0.0, 3.5 * pw.y, min(pf.y, 1.0 - pf.y))
    );
    float panelGain = 0.72 + hash(pid) * 0.28;
    float panelMode = hash(pid + 7.0);

    vec2 ledCoord = uv * PANELS * LEDS;
    vec2 led = floor(ledCoord);
    vec2 ledF = fract(ledCoord) - 0.5;
    float fw = fwidth(ledCoord.x);
    float dotMask = 1.0 - smoothstep(0.3 - fw, 0.3 + fw, length(ledF));
    dotMask = mix(dotMask, 0.3, clamp((fw - 0.35) * 2.5, 0.0, 1.0));
    vec2 s = (led + 0.5) / (PANELS * LEDS);

    // Wordmark: full strength on the wall scene, dimmed behind the others.
    vec2 wordUv = vec2((s.x - 0.5) / 0.30 + 0.5, (s.y - 0.52) / 0.13 + 0.5);
    float word = mix(
      sampleWord(uWordA, wordUv + vec2(0.0, uDriftA)),
      sampleWord(uWordB, wordUv + vec2(0.0, uDriftB)),
      uWordMix
    ) * uWordReady;
    // Kept well below the page text in brightness so copy on top stays readable.
    float wordGain = mix(uSceneA == 0 ? 0.6 : 0.2, uSceneB == 0 ? 0.6 : 0.2, uSceneMix);

    // One call site inside a two-step loop: the compiler inlines the scenes
    // once instead of twice (Mesa took very long on the doubled shader), and
    // a scene with no weight is skipped entirely.
    vec3 scene = vec3(0.0);
    for (int k = 0; k < 2; k++) {
      float w = k == 0 ? 1.0 - uSceneMix : uSceneMix;
      if (w > 0.001) {
        scene += sceneColour(k == 0 ? uSceneA : uSceneB, led, s, panelMode) * w;
      }
    }
    vec3 content = max(scene, vec3(word * wordGain));

    vec2 c = vUv * 2.0 - 1.0;
    vec2 lampPos = uPointer * vec2(0.42, 0.30);
    float lamp = pow(1.0 - smoothstep(0.0, 0.7, length(c * vec2(1.0, 0.62) - lampPos)), 2.0);
    vec3 tint = mix(vec3(0.74, 0.76, 0.86), uNeonLead, 0.2 + lamp * 0.25);
    // Alarm red keeps its own hue; everything else takes the LED tint.
    float red = clamp((content.r - content.g) * 2.0, 0.0, 1.0);
    vec3 lit = mix(tint * content.g, content, red);
    vec3 col = lit * dotMask * panelGain + vec3(0.035, 0.035, 0.055) * dotMask * panelGain;
    col *= 1.0 - seam;

    vec2 corner = abs(fract(pc + 0.5) - 0.5);
    float cross = (1.0 - smoothstep(0.0, 1.2 * pw.x, corner.x)) * (1.0 - smoothstep(0.06, 0.06 + pw.y, corner.y))
                + (1.0 - smoothstep(0.0, 1.2 * pw.y, corner.y)) * (1.0 - smoothstep(0.06, 0.06 + pw.x, corner.x));
    col += vec3(0.55, 0.56, 0.62) * clamp(cross, 0.0, 1.0) * 0.6;
    col *= uIntensity * (0.6 + lamp * 0.25);

    // Paper: light graph paper rising from the bottom with a curved, bulging
    // leading edge (screen space), the wordmark faintly drawn in ink dots.
    vec2 sc = gl_FragCoord.xy / uResolution;
    float edge = mix(-0.25, 1.25, uPaper) + 0.12 * (1.0 - pow(abs(sc.x - 0.5) * 2.0, 2.0));
    float paperMask = 1.0 - smoothstep(edge - 0.004, edge + 0.004, sc.y);
    vec2 gp = uv * PANELS * 4.0;
    vec2 gw = fwidth(gp);
    vec2 gd = abs(fract(gp - 0.5) - 0.5) / gw;
    float fine = 1.0 - smoothstep(0.0, 1.0, min(gd.x, gd.y));
    vec3 paper = vec3(0.905, 0.918, 0.94);
    paper = mix(paper, vec3(0.78, 0.8, 0.84), fine * 0.35);
    paper = mix(paper, vec3(0.6, 0.62, 0.68), clamp(cross, 0.0, 1.0) * 0.9);
    paper = mix(paper, vec3(0.2, 0.21, 0.26), word * dotMask * 0.35);
    col = mix(col, paper, paperMask);

    float haze = 1.0 - smoothstep(14.0, 40.0, vDepth);
    float vignette = 1.0 - smoothstep(0.5, 1.3, length(c));
    float edgeFade = mix(haze * vignette, 1.0, paperMask);
    gl_FragColor = vec4(col * mix(edgeFade, 1.0, paperMask), 1.0);
  }
`;

/** Renders a word once into a canvas texture (red channel = ink). */
async function drawWordmark(text: string): Promise<THREE.CanvasTexture> {
  const font = '800 360px "Archivo Variable"';
  await document.fonts.load(font);
  const canvas = document.createElement("canvas");
  canvas.width = 2048;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#fff";
    ctx.font = font;
    ctx.fontStretch = "expanded";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 12, canvas.width * 0.96);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return tex;
}

/** Digits of a countdown clock, HH MM SS, from 01:23:45 down. */
function timerDigits(t: number, out: number[]): void {
  const left = Math.max(0, 5025 - Math.floor(t));
  const h = Math.floor(left / 3600);
  const m = Math.floor((left % 3600) / 60);
  const s = left % 60;
  out[0] = Math.floor(h / 10);
  out[1] = h % 10;
  out[2] = Math.floor(m / 10);
  out[3] = m % 10;
  out[4] = Math.floor(s / 10);
  out[5] = s % 10;
}

export function LedWall({
  intensity = 0.8,
  words = ["OFFCON"],
}: {
  intensity?: number;
  /** Words shown across the wall, one per scroll section, crossfaded. */
  words?: readonly string[];
}) {
  const material = useRef<THREE.ShaderMaterial>(null);
  const wordTextures = useRef<THREE.CanvasTexture[]>([]);
  const size = useThree((st) => st.size);
  const key = words.join("\n");

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uBend: { value: 7.5 },
      uPointer: { value: new THREE.Vector2() },
      uNeonLead: { value: new THREE.Color(0.3, 0.4, 1) },
      uIntensity: { value: 1 },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uWordA: { value: null as THREE.Texture | null },
      uWordB: { value: null as THREE.Texture | null },
      uWordMix: { value: 0 },
      uWordReady: { value: 0 },
      uDriftA: { value: 0 },
      uDriftB: { value: 0 },
      uSceneA: { value: 0 },
      uSceneB: { value: 0 },
      uSceneMix: { value: 0 },
      uPaper: { value: 0 },
      uDigits: { value: [0, 1, 2, 3, 4, 5] },
    }),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void Promise.all(key.split("\n").map(drawWordmark)).then((texs) => {
      if (cancelled) {
        for (const t of texs) t.dispose();
        return;
      }
      wordTextures.current = texs;
    });
    return () => {
      cancelled = true;
      for (const t of wordTextures.current) t.dispose();
      wordTextures.current = [];
    };
  }, [key]);

  useFrame(({ gl }, dt) => {
    // three keeps the object passed as `uniforms`; the cast restores its shape.
    const u = material.current?.uniforms as typeof uniforms | undefined;
    if (!u) return;
    u.uTime.value += dt;
    u.uPointer.value.set(pointer.smooth.x, pointer.smooth.y);
    u.uNeonLead.value.setRGB(neon.lead[0], neon.lead[1], neon.lead[2]);
    u.uIntensity.value = intensity;
    const dpr = gl.getPixelRatio();
    u.uResolution.value.set(size.width * dpr, size.height * dpr);

    // Words: each drifts relative to its own section, so hand-overs are smooth.
    const texs = wordTextures.current;
    const n = texs.length;
    const pos = scroll.progress * Math.max(0, n - 1);
    const i = Math.min(Math.max(0, n - 1), Math.floor(pos));
    const f = pos - i;
    u.uWordA.value = texs[i] ?? null;
    u.uWordB.value = texs[Math.min(n - 1, i + 1)] ?? null;
    u.uWordMix.value = f < 0.4 ? 0 : f > 0.6 ? 1 : (f - 0.4) / 0.2;
    u.uWordReady.value = n > 0 ? 1 : 0;
    u.uDriftA.value = f * 0.35;
    u.uDriftB.value = (f - 1) * 0.35;

    u.uSceneA.value = stage.a;
    u.uSceneB.value = stage.b;
    u.uSceneMix.value = stage.mix;
    u.uPaper.value = stage.paper;
    timerDigits(u.uTime.value, u.uDigits.value);
  });

  return (
    <mesh position={[0, 0, -9]} frustumCulled={false}>
      <planeGeometry args={[52, 30, 96, 60]} />
      <shaderMaterial
        ref={material}
        uniforms={uniforms}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        depthWrite={false}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}
