import { MeshTransmissionMaterial } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { reaction } from "../motion/reaction";
import { scroll } from "../motion/scroll";
import { stage } from "../motion/stage";
import { damp, heroTelemetry, pointer, range } from "../motion/telemetry";
import { PHASE_MS, transition } from "../motion/transition";
import { createSkullGeometry, EYE_ANCHORS, EYE_RADIUS, hexCorners } from "./skullGeometry";

/**
 * The OFFCON skull cut from glass (ported from the OFFCON platform frontend,
 * ambient mode only).
 *
 * - The pointer adds a damped tilt; `faceForward` keeps the mark square to the
 *   viewer (sign-in) instead of letting the pointer turn it (dashboard).
 * - A refused sign-in shakes the head with decaying amplitude and blinks the
 *   eyes red. A successful one swings it square and dives into the right eye.
 * - A wireframe ghost trails the solid by a slower damping constant.
 * - Eye badges are siblings, not children: drei hides the transmission mesh
 *   while rendering its refraction buffer and would hide children with it.
 */
/** A pose on the scroll timeline (from the OFFCON landing page). */
interface Keyframe {
  at: number;
  rotation: [number, number, number];
  position: [number, number, number];
  scale: number;
}

// One pose per showcase section (progress 0, .25, .5, .75, 1), each on the
// side opposite that section's text, so the glass never sits under the copy.
const TIMELINE: Keyframe[] = [
  { at: 0.0, rotation: [0.12, -0.35, 0], position: [1.7, -0.15, -0.4], scale: 0.95 },
  { at: 0.25, rotation: [0.35, Math.PI * 0.85, 0.12], position: [-1.8, 0.1, -0.6], scale: 0.9 },
  { at: 0.5, rotation: [-0.28, Math.PI * 1.9, -0.34], position: [1.9, -0.2, -0.3], scale: 0.95 },
  { at: 0.75, rotation: [0.62, Math.PI * 2.9, 0.5], position: [-1.8, 0.25, -0.2], scale: 0.9 },
  { at: 1.0, rotation: [0, Math.PI * 4, 0], position: [0, 0.75, -1.4], scale: 0.85 },
];

const POSES = TIMELINE.map((k) => ({
  at: k.at,
  quaternion: new THREE.Quaternion().setFromEuler(new THREE.Euler(...k.rotation, "XYZ")),
  position: new THREE.Vector3(...k.position),
  scale: k.scale,
}));

/** `ambient`: the pointer moves it (sign-in, dashboard). `scroll`: it tumbles
 *  along TIMELINE with the page, and the pointer adds a tilt on top. */
export type SkullMode = "ambient" | "scroll";

export function GlassSkull({
  anchor = [0, 0, 0],
  faceForward = true,
  mode = "ambient",
}: {
  anchor?: [number, number, number];
  faceForward?: boolean;
  mode?: SkullMode;
}) {
  const solid = useRef<THREE.Mesh>(null);
  const ghost = useRef<THREE.LineSegments>(null);
  const ink = useRef<THREE.LineSegments>(null);
  const inkMaterial = useRef<THREE.LineBasicMaterial>(null);
  const badges = useRef<THREE.Group>(null);
  const eyeMaterials = useRef<(THREE.MeshBasicMaterial | THREE.LineBasicMaterial)[]>([]);

  const geometry = useMemo(() => createSkullGeometry(1), []);
  const outline = useMemo(() => new THREE.EdgesGeometry(geometry, 30), [geometry]);

  // Silver ring on the left eye, violet plate on the right: the mark's asymmetry.
  const eyes = useMemo(() => {
    const shift =
      (geometry.userData.centerOffset as THREE.Vector3 | undefined) ?? new THREE.Vector3();
    return EYE_ANCHORS.map((a, i) => {
      const corners = hexCorners(0, 0, EYE_RADIUS * 0.84);
      const ring = new THREE.BufferGeometry().setFromPoints(
        corners.map((c) => new THREE.Vector3(c.x, c.y, 0)),
      );
      const shape = new THREE.Shape();
      corners.forEach((c, j) => {
        if (j === 0) shape.moveTo(c.x, c.y);
        else shape.lineTo(c.x, c.y);
      });
      shape.closePath();
      return {
        ring,
        plate: new THREE.ShapeGeometry(shape),
        filled: i === 1,
        color: i === 1 ? "#A855F7" : "#E8E8F2",
        position: [a.x + shift.x, a.y + shift.y, 0] as [number, number, number],
      };
    });
  }, [geometry]);

  useEffect(
    () => () => {
      geometry.dispose();
      outline.dispose();
      for (const e of eyes) {
        e.ring.dispose();
        e.plate.dispose();
      }
    },
    [geometry, outline, eyes],
  );

  // Reused every frame; allocating inside useFrame would churn the GC at 60 fps.
  const scratchRef = useRef({
    target: new THREE.Quaternion(),
    extra: new THREE.Quaternion(),
    euler: new THREE.Euler(),
    pos: new THREE.Vector3(),
    identity: new THREE.Quaternion(),
  });
  const smoothScale = useRef(1);
  const fps = useRef({ frames: 0, elapsed: 0 });

  useFrame((_, dt) => {
    const mesh = solid.current;
    if (!mesh) return;
    const scratch = scratchRef.current;

    let baseScale = 1;
    if (mode === "scroll") {
      // Slerp between the keyframes around the scroll position; quaternions
      // avoid the gimbal snap Euler angles show on the edge-on passes.
      const p = scroll.progress;
      let i = 0;
      while (i < POSES.length - 2 && p > (POSES[i + 1]?.at ?? 1)) i++;
      const ka = POSES[i];
      const kb = POSES[i + 1];
      if (ka && kb) {
        const t = range(p, ka.at, kb.at);
        const ts = t * t * (3 - 2 * t);
        scratch.target.copy(ka.quaternion).slerp(kb.quaternion, ts);
        scratch.pos.copy(ka.position).lerp(kb.position, ts);
        baseScale = THREE.MathUtils.lerp(ka.scale, kb.scale, ts);
      }
      scratch.euler.set(
        -pointer.smooth.y * 0.34,
        pointer.smooth.x * 0.45,
        pointer.smooth.x * -0.08,
        "XYZ",
      );
      scratch.target.multiply(scratch.extra.setFromEuler(scratch.euler));
    } else {
      // Square to camera, plus a slow idle yaw when allowed to turn.
      const idle = faceForward ? 0 : Math.sin(performance.now() / 7000) * 0.5;
      const gain = faceForward ? 1 : 4.2;
      scratch.euler.set(
        -pointer.smooth.y * 0.11 * gain,
        pointer.smooth.x * 0.15 * gain + idle,
        pointer.smooth.x * -0.03 * gain,
        "XYZ",
      );
      scratch.target.copy(scratch.identity).multiply(scratch.extra.setFromEuler(scratch.euler));
      scratch.pos.set(anchor[0], anchor[1], anchor[2]);
    }

    // Refused sign-in: a decaying "no" shake on top of whatever it was doing.
    if (reaction.phase === "denied") {
      const t = reaction.progress;
      scratch.euler.set(0, Math.sin(t * Math.PI * 6) * 0.6 * (1 - t) * (1 - t), 0, "XYZ");
      scratch.target.multiply(scratch.extra.setFromEuler(scratch.euler));
    }

    let targetScale = baseScale;
    scratch.pos.x += pointer.smooth.x * 0.42;
    scratch.pos.y += pointer.smooth.y * 0.3 - scroll.velocity * 0.004;

    // Successful sign-in: square to camera, rush the right eye socket.
    if (transition.phase !== "idle") {
      const elapsed = performance.now() - transition.startedAt;
      const dive = range(elapsed, PHASE_MS.ripple, PHASE_MS.ripple + PHASE_MS.dive);
      const rush = dive * dive * dive;
      scratch.target.copy(scratch.identity);
      targetScale = THREE.MathUtils.lerp(baseScale, 26, rush);
      const eye = EYE_ANCHORS[1];
      scratch.pos.x -= eye.x * targetScale * rush * 0.92;
      scratch.pos.y -= eye.y * targetScale * rush * 0.92;
    }

    mesh.quaternion.slerp(scratch.target, 1 - Math.exp(-6 * dt));
    mesh.position.lerp(scratch.pos, 1 - Math.exp(-(transition.phase !== "idle" ? 9 : 7) * dt));
    smoothScale.current = damp(
      smoothScale.current,
      targetScale,
      transition.phase !== "idle" ? 11 : 6,
      dt,
    );
    mesh.scale.setScalar(smoothScale.current);

    // Eye colour answers the reaction: blinking red when refused.
    for (const [i, m] of eyeMaterials.current.entries()) {
      if (reaction.phase === "denied") {
        const blink = Math.sin(reaction.progress * Math.PI * 8) > -0.2 ? 1 : 0.25;
        m.color.setRGB(blink, 0.12 * blink, 0.16 * blink);
      } else if (i % 2 === 0) {
        m.color.setRGB(0.91, 0.91, 0.95);
      } else {
        m.color.setRGB(0.66, 0.33, 0.97);
      }
    }

    // On the paper scene the glass gives way to an ink wireframe (alche's
    // light sections do the same with their logo).
    const onPaper = stage.paper > 0.5;
    mesh.visible = !onPaper;
    if (badges.current) {
      badges.current.visible = !onPaper;
      badges.current.quaternion.copy(mesh.quaternion);
      badges.current.position.copy(mesh.position);
      badges.current.scale.copy(mesh.scale);
    }
    if (ink.current && inkMaterial.current) {
      ink.current.quaternion.copy(mesh.quaternion);
      ink.current.position.copy(mesh.position);
      ink.current.scale.copy(mesh.scale);
      inkMaterial.current.opacity = stage.paper;
    }
    if (ghost.current) {
      ghost.current.quaternion.slerp(mesh.quaternion, 1 - Math.exp(-2.4 * dt));
      ghost.current.position.lerp(mesh.position, 1 - Math.exp(-3 * dt));
      ghost.current.scale.setScalar(smoothScale.current * 1.045);
    }

    // The smear: moving the pointer swirls the refraction inside the glass and
    // spreads its colours; stillness lets it settle (pointer.energy decays).
    const glass = mesh.material as THREE.MeshPhysicalMaterial & {
      distortion: number;
      temporalDistortion: number;
      chromaticAberration: number;
    };
    // Fast scrolling frosts it a little, which reads as the glass resisting.
    const e = Math.max(pointer.energy, Math.min(1, Math.abs(scroll.velocity) * 0.02));
    glass.distortion = 0.14 + e * 0.55;
    glass.temporalDistortion = 0.06 + e * 0.32;
    glass.chromaticAberration = 0.5 + e * 0.7;
    glass.roughness = 0.05 + Math.min(0.2, Math.abs(scroll.velocity) * 0.0018);

    const q = mesh.quaternion;
    heroTelemetry.quaternion = [q.x, q.y, q.z, q.w];
    const f = fps.current;
    if (dt < 0.25) {
      f.frames += 1;
      f.elapsed += dt;
    }
    if (f.elapsed >= 0.5) {
      heroTelemetry.fps = Math.round(f.frames / f.elapsed);
      f.frames = 0;
      f.elapsed = 0;
    }
  });

  const keepMaterial = (m: THREE.MeshBasicMaterial | THREE.LineBasicMaterial | null): void => {
    if (m && !eyeMaterials.current.includes(m)) eyeMaterials.current.push(m);
  };

  return (
    <group>
      <mesh ref={solid} geometry={geometry}>
        {/* resolution × samples is the frame budget: transmission re-renders the
            scene into an FBO every frame. */}
        <MeshTransmissionMaterial
          samples={6}
          resolution={512}
          transmission={1}
          thickness={1.4}
          roughness={0.05}
          ior={1.62}
          chromaticAberration={0.5}
          anisotropicBlur={0.05}
          distortion={0.14}
          distortionScale={0.28}
          temporalDistortion={0.06}
          clearcoat={1}
          clearcoatRoughness={0.08}
          attenuationDistance={2.4}
          attenuationColor="#e4dcff"
          color="#ffffff"
          background={new THREE.Color("#000000")}
          toneMapped={false}
        />
      </mesh>

      <group ref={badges}>
        {eyes.map((eye, i) => (
          <group key={i} position={eye.position}>
            {eye.filled && (
              <mesh geometry={eye.plate}>
                <meshBasicMaterial
                  ref={keepMaterial}
                  color={eye.color}
                  transparent
                  opacity={0.55}
                  depthWrite={false}
                  blending={THREE.AdditiveBlending}
                  side={THREE.DoubleSide}
                  toneMapped={false}
                />
              </mesh>
            )}
            <lineLoop geometry={eye.ring}>
              <lineBasicMaterial
                ref={keepMaterial}
                color={eye.color}
                transparent
                opacity={0.95}
                depthWrite={false}
                blending={THREE.AdditiveBlending}
                toneMapped={false}
              />
            </lineLoop>
          </group>
        ))}
      </group>

      <lineSegments ref={ink} geometry={outline} frustumCulled={false}>
        <lineBasicMaterial
          ref={inkMaterial}
          color="#1b1c24"
          transparent
          opacity={0}
          depthWrite={false}
        />
      </lineSegments>

      <lineSegments ref={ghost} geometry={outline} frustumCulled={false}>
        <lineBasicMaterial
          color="#8B5CF6"
          transparent
          opacity={0.28}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </lineSegments>
    </group>
  );
}
