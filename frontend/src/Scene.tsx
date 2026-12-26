import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  memo,
} from "react";
import type { MutableRefObject } from "react";
import {
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  CylinderGeometry,
  Euler,
  Matrix4,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from "three";
import type { Config, Sample } from "./types";

export type Quality = "Performance" | "Balanced" | "High";
export type Frames = {
  previous: Sample | null;
  current: Sample | null;
  received: number;
  dropped: number;
  renderedTime?: number;
  fps?: number;
  frameMs?: number;
};
type FrameRef = MutableRefObject<Frames>;

function Resources() {
  return {
    box: new BoxGeometry(1, 1, 1),
    wheel: new CylinderGeometry(1, 1, 1, 12),
    detailWheel: new CylinderGeometry(1, 1, 1, 24),
    paint: new MeshStandardMaterial({ color: "#507b3f", roughness: 0.68 }),
    trailer: new MeshStandardMaterial({ color: "#687b52", roughness: 0.75 }),
    rubber: new MeshStandardMaterial({ color: "#20282b", roughness: 0.9 }),
    metal: new MeshStandardMaterial({ color: "#9aa397", metalness: 0.35 }),
    glass: new MeshStandardMaterial({ color: "#87a7a4", roughness: 0.28 }),
    cargo: new MeshStandardMaterial({ color: "#c09a52" }),
    road: new MeshStandardMaterial({ color: "#353c3d", roughness: 0.95 }),
    stripe: new MeshStandardMaterial({ color: "#d8d0a8" }),
  };
}
type Assets = ReturnType<typeof Resources>;

function Rig({
  config,
  frames,
  quality,
  assets,
}: {
  config: Config;
  frames: FrameRef;
  quality: Quality;
  assets: Assets;
}) {
  const bodies = useRef<any[]>([]);
  const wheels = useRef<any[][]>([]);
  const p = new Vector3(),
    endP = new Vector3(),
    q = new Quaternion(),
    endQ = new Quaternion();
  const configs = [null, ...config.vehicle.trailers];
  useFrame(() => {
    const { previous, current, received } = frames.current;
    if (!current) return;
    frames.current.renderedTime = current.time_s;
    const alpha = Math.min(1, Math.max(0, (performance.now() - received) / 50));
    current.poses.forEach((pose, i) => {
      const group = bodies.current[i];
      if (!group) return;
      const from = previous?.poses[i] || pose;
      p.fromArray(from.position).lerp(endP.fromArray(pose.position), alpha);
      q.fromArray(from.orientation).slerp(
        endQ.fromArray(pose.orientation),
        alpha,
      );
      group.position.copy(p);
      group.quaternion.copy(q);
      (wheels.current[i] || []).forEach((wheel, j) => {
        if (!wheel) return;
        const a =
          previous?.wheel_angles[i]?.[j] ?? current.wheel_angles[i]?.[j] ?? 0;
        const b = current.wheel_angles[i]?.[j] ?? a;
        const sa = previous?.steer_angles[i]?.[j] ?? 0;
        const sb = current.steer_angles[i]?.[j] ?? sa;
        wheel.rotation.set(0, sa + (sb - sa) * alpha, -(a + (b - a) * alpha));
      });
    });
  });
  return (
    <>
      {configs.map((t, i) => {
        const tractor = !t,
          length = tractor ? 2.7 : t.length_m,
          width = tractor ? config.vehicle.track_width_m : t.width_m;
        const radius = tractor
          ? config.vehicle.tyre_radius_m
          : t.wheel_radius_m;
        const wheelWidth = tractor
          ? config.vehicle.tyre_width_m
          : t.wheel_width_m;
        const track = tractor ? width : width * 0.78;
        const xs = tractor
          ? [config.vehicle.wheelbase_m / 2, -config.vehicle.wheelbase_m / 2]
          : Array.from({ length: t.axles }, (_, a) =>
              t.axles === 1
                ? 0
                : length * 0.32 - (a * length * 0.64) / (t.axles - 1),
            );
        return (
          <group
            key={i}
            ref={(v) => {
              bodies.current[i] = v;
            }}
            position={[-i * 5.2, 0.85, 0]}
          >
            <mesh
              geometry={assets.box}
              material={tractor ? assets.paint : assets.trailer}
              scale={[length, tractor ? 0.62 : 0.72, width]}
              castShadow={quality !== "Performance"}
            />
            {tractor && (
              <>
                <mesh
                  geometry={assets.box}
                  material={assets.paint}
                  position={[0.73, 0.62, 0]}
                  scale={[0.83, 0.78, 0.78]}
                />
                {quality !== "Performance" && (
                  <mesh
                    geometry={assets.box}
                    material={assets.glass}
                    position={[0.81, 0.69, 0.406]}
                    scale={[0.55, 0.42, 0.018]}
                  />
                )}
              </>
            )}
            {!tractor &&
              t.cargo_mass_kg > 0 &&
              Array.from(
                {
                  length:
                    quality === "Performance" ? 1 : quality === "High" ? 12 : 5,
                },
                (_, j) => (
                  <mesh
                    key={j}
                    geometry={assets.box}
                    material={assets.cargo}
                    position={[
                      quality === "Performance"
                        ? 0
                        : -length * 0.34 + (j % 5) * length * 0.17,
                      0.36 + t.cargo_height_m / 2,
                      0,
                    ]}
                    scale={[
                      quality === "Performance" ? length * 0.85 : length * 0.15,
                      t.cargo_height_m,
                      width * 0.78,
                    ]}
                  />
                ),
              )}
            {xs
              .flatMap((x) =>
                [track / 2, -track / 2].map((y) => [
                  x,
                  -((tractor ? 0.62 : 0.72) / 2 + radius * 0.45),
                  -y,
                ]),
              )
              .map(([x, y, z], j) => (
                <group key={j} position={[x, y, z]}>
                  <group
                    ref={(v) => {
                      if (!wheels.current[i]) wheels.current[i] = [];
                      wheels.current[i][j] = v;
                    }}
                  >
                    <mesh
                      geometry={
                        quality === "High" ? assets.detailWheel : assets.wheel
                      }
                      material={assets.rubber}
                      rotation={[Math.PI / 2, 0, 0]}
                      scale={[radius, wheelWidth, radius]}
                    />
                    {quality !== "Performance" && (
                      <mesh
                        geometry={assets.wheel}
                        material={assets.metal}
                        rotation={[Math.PI / 2, 0, 0]}
                        scale={[radius * 0.5, wheelWidth * 1.02, radius * 0.5]}
                      />
                    )}
                  </group>
                </group>
              ))}
          </group>
        );
      })}
    </>
  );
}

function Road({ config, assets }: { config: Config; assets: Assets }) {
  const stripes = useRef<any>(null);
  const orientation = useMemo(() => {
    const d = Math.PI / 180;
    const bullet = new Quaternion().setFromEuler(
      new Euler(
        config.road.cross_slope_deg * d,
        config.road.slope_deg * d,
        0,
        "XYZ",
      ),
    );
    const map = new Quaternion().setFromAxisAngle(
      new Vector3(1, 0, 0),
      -Math.PI / 2,
    );
    return map
      .clone()
      .multiply(bullet)
      .multiply(map.clone().invert())
      .multiply(map);
  }, [config.road.cross_slope_deg, config.road.slope_deg]);
  const road = useMemo(() => {
    const {
      road_type: type,
      curve_radius_m: radius,
      width_m: width,
    } = config.road;
    const points: { x: number; z: number; heading: number }[] = [];
    const wavelength =
      Math.max(8, (config.vehicle.target_speed_kmh / 3.6) * 6) / (2 * Math.PI);
    for (let s = -80; s <= 80; s++) {
      if (type === "curved") {
        const h = s / radius;
        points.push({
          x: radius * Math.sin(h),
          z: radius * (Math.cos(h) - 1),
          heading: h,
        });
      } else if (type === "s-shaped") {
        const h = (wavelength / radius) * Math.sin(s / wavelength);
        points.push({ x: s, z: 0, heading: h });
      } else points.push({ x: s, z: 0, heading: 0 });
    }
    if (type === "s-shaped") {
      for (let i = 81; i < points.length; i++) {
        const h = (points[i - 1].heading + points[i].heading) / 2;
        points[i].x = points[i - 1].x + Math.cos(h);
        points[i].z = points[i - 1].z - Math.sin(h);
      }
      for (let i = 79; i >= 0; i--) {
        const h = (points[i + 1].heading + points[i].heading) / 2;
        points[i].x = points[i + 1].x - Math.cos(h);
        points[i].z = points[i + 1].z + Math.sin(h);
      }
    }
    const vertices: number[] = [],
      indices: number[] = [];
    points.forEach((p, i) => {
      const dx = (Math.sin(p.heading) * width) / 2,
        dz = (Math.cos(p.heading) * width) / 2;
      vertices.push(p.x - dx, 0, p.z - dz, p.x + dx, 0, p.z + dz);
      if (i < points.length - 1) {
        const n = i * 2;
        indices.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
      }
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute(vertices, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return { geometry, points };
  }, [
    config.road.road_type,
    config.road.curve_radius_m,
    config.road.width_m,
    config.vehicle.target_speed_kmh,
  ]);
  useEffect(() => () => road.geometry.dispose(), [road]);
  useLayoutEffect(() => {
    if (!stripes.current) return;
    const matrix = new Matrix4();
    for (let i = 0; i < 80; i++) {
      const p = road.points[i * 2];
      matrix.compose(
        new Vector3(p.x, 0.012, p.z),
        new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), p.heading),
        new Vector3(0.85, 0.015, 0.07),
      );
      stripes.current.setMatrixAt(i, matrix);
    }
    stripes.current.instanceMatrix.needsUpdate = true;
  }, [road]);
  return (
    <group quaternion={orientation} position={[0, -0.03, 0]}>
      <mesh geometry={road.geometry} material={assets.road} receiveShadow />
      <instancedMesh
        ref={stripes}
        args={[assets.box, assets.stripe, 80]}
        position={[0, 0.015, 0]}
      />
    </group>
  );
}

function Camera({ view, frames }: { view: string; frames: FrameRef }) {
  const camera = useThree((s) => s.camera);
  const orbit = useRef<any>(null);
  const last = useRef(new Vector3());
  useEffect(() => {
    const p = frames.current.current?.poses[0]?.position || [0, 0.85, 0];
    const offsets: Record<string, number[]> = {
      Front: [8, 3, 0],
      Rear: [-8, 3, 0],
      Side: [0, 3, 9],
      Top: [0, 14, 0.1],
      Driver: [1.1, 1.25, 0],
      Follow: [-7, 4, 7],
      Orbit: [8, 7, 12],
    };
    const o = offsets[view] || offsets.Orbit;
    camera.position.set(p[0] + o[0], p[1] + o[1], p[2] + o[2]);
    last.current.fromArray(p);
    orbit.current?.target.copy(last.current);
    camera.lookAt(last.current);
  }, [view, camera, frames]);
  useFrame(() => {
    const p = frames.current.current?.poses[0]?.position;
    if (!p) return;
    const next = new Vector3().fromArray(p);
    const delta = next.clone().sub(last.current);
    camera.position.add(delta);
    orbit.current?.target.add(delta);
    last.current.copy(next);
  });
  return (
    <OrbitControls
      ref={orbit}
      makeDefault
      minDistance={2}
      maxDistance={35}
      maxPolarAngle={Math.PI * 0.49}
    />
  );
}

function FrameRate({
  setFps,
  frames,
}: {
  setFps: (n: number) => void;
  frames: FrameRef;
}) {
  const counts = useRef({ n: 0, t: 0 });
  useFrame((_, delta) => {
    const c = counts.current;
    c.n++;
    c.t += delta;
    if (c.t >= 1) {
      const fps = Math.round(c.n / c.t);
      frames.current.fps = fps;
      frames.current.frameMs = Number(((1000 * c.t) / c.n).toFixed(1));
      setFps(fps);
      c.n = 0;
      c.t = 0;
    }
  });
  return null;
}

export default memo(function Scene({
  config,
  frames,
  view = "Orbit",
  quality = "Balanced",
}: {
  config: Config;
  frames: FrameRef;
  view?: string;
  quality?: Quality;
}) {
  const assets = useMemo(Resources, []);
  const [fps, setFps] = useState(0);
  useEffect(
    () => () => {
      Object.values(assets).forEach((a) => a.dispose());
    },
    [assets],
  );
  return (
    <div className="scene-canvas">
      <Canvas
        shadows={quality !== "Performance"}
        dpr={
          quality === "Performance"
            ? 0.75
            : quality === "High"
              ? [1, 2]
              : [1, 1.25]
        }
        gl={{
          antialias: quality !== "Performance",
          powerPreference: "high-performance",
        }}
        camera={{ position: [8, 7, 12], fov: 42 }}
      >
        <color attach="background" args={["#10191e"]} />
        <ambientLight intensity={1.2} />
        <directionalLight
          position={[5, 12, 7]}
          intensity={2.2}
          castShadow={quality !== "Performance"}
          shadow-mapSize={quality === "High" ? [1024, 1024] : [512, 512]}
        />
        <Rig
          config={config}
          frames={frames}
          quality={quality}
          assets={assets}
        />
        <Road config={config} assets={assets} />
        <Camera view={view} frames={frames} />
        <FrameRate setFps={setFps} frames={frames} />
      </Canvas>
      <span className="fps-indicator">{fps || "—"} FPS</span>
    </div>
  );
});
