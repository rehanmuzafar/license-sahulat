import { useFrame } from "@react-three/fiber";
import { useRef } from "react";
import * as THREE from "three";
import { scroll } from "../motion/scroll";
import { damp, pointer } from "../motion/telemetry";

/**
 * Camera parallax: the pointer offsets the camera laterally and re-aims it at
 * the origin, which gives true parallax between dust, skull and grid. Damped
 * and frame-rate independent.
 */
export function Rig() {
  const target = useRef(new THREE.Vector3());

  useFrame(({ camera }, dt) => {
    // Scroll pulls back through the first half and pushes in for the finale.
    const p = scroll.progress;
    const z = 6.4 - Math.sin(p * Math.PI) * 1.4 - p * 0.6;
    const y = Math.sin(p * Math.PI * 2) * 0.35;
    camera.position.x = damp(camera.position.x, pointer.smooth.x * 0.85, 3.2, dt);
    camera.position.y = damp(camera.position.y, y + pointer.smooth.y * 0.5, 3.2, dt);
    camera.position.z = damp(camera.position.z, z, 2.6, dt);
    target.current.set(pointer.smooth.x * -0.25, pointer.smooth.y * -0.15, 0);
    camera.lookAt(target.current);
  });

  return null;
}
