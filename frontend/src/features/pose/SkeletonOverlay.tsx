import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Line, Trail } from '@react-three/drei';
import { Bloom, EffectComposer } from '@react-three/postprocessing';
import * as THREE from 'three';
import { LANDMARK_COUNT, POSE_CONNECTION_PAIRS } from './connections';
import { getLatestPose, usePoseStore } from './poseStore';

const BONE_COLOR = '#7c5cff';
const JOINT_COLOR = '#3ddc97';
/** Joints/bones below this confidence are hidden rather than guessed at. */
const VIS_GATE = 0.5;
/** Joint sphere radius, in stage pixels (the ortho camera is 1:1 with pixels). */
const JOINT_RADIUS = 4.5;
const L_WRIST = 15;
const R_WRIST = 16;

interface Dims {
  w: number;
  h: number;
}

/** Structural view of drei's <Line> instance — avoids importing three-stdlib types. */
type LineHandle = {
  visible: boolean;
  geometry: { setPositions: (array: number[]) => void };
  material: { opacity: number };
};

/**
 * Maps the orthographic camera 1:1 onto container pixels: x right from 0,
 * y up from 0. Every landmark can then be positioned in plain CSS pixels.
 */
function OrthoRig({ w, h }: Dims) {
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    const cam = camera as THREE.OrthographicCamera;
    cam.left = 0;
    cam.right = w;
    cam.top = h;
    cam.bottom = 0;
    cam.near = -1000;
    cam.far = 1000;
    cam.position.set(0, 0, 10);
    cam.lookAt(0, 0, 0);
    cam.updateProjectionMatrix();
  }, [camera, w, h]);
  return null;
}

function PoseScene({ disp, video }: { disp: Dims; video: Dims }) {
  const lineRefs = useRef<(LineHandle | null)[]>([]);
  const jointsRef = useRef<THREE.InstancedMesh>(null);
  const leftWristRef = useRef<THREE.Mesh>(null!);
  const rightWristRef = useRef<THREE.Mesh>(null!);

  const [trailsLive, setTrailsLive] = useState(false);
  const trailsLiveRef = useRef(false);

  const dummy = useMemo(() => new THREE.Object3D(), []);
  // MeshBasicMaterial has no emissive channel; pushing the color past 1.0 is what
  // makes Bloom (luminanceThreshold 1) treat the joints as light sources.
  const jointColor = useMemo(() => new THREE.Color(JOINT_COLOR).multiplyScalar(2.2), []);

  // Reused per-frame scratch — no allocation inside the 30Hz loop.
  const projected = useMemo(
    () => Array.from({ length: LANDMARK_COUNT }, () => ({ x: 0, y: 0, v: 0 })),
    [],
  );

  useFrame(() => {
    const pose = getLatestPose();
    const stale = !pose || performance.now() - pose.t > 500;

    if (stale) {
      for (const p of projected) p.v = 0;
    } else {
      // object-fit: cover — the video is scaled up until it covers the stage and
      // the overflow is cropped evenly on both axes.
      const scale = Math.max(disp.w / video.w, disp.h / video.h);
      const renderedW = video.w * scale;
      const renderedH = video.h * scale;
      const offX = (disp.w - renderedW) / 2;
      const offY = (disp.h - renderedH) / 2;

      for (let i = 0; i < LANDMARK_COUNT; i++) {
        const lm = pose!.landmarks[i];
        const p = projected[i];
        if (!lm) {
          p.v = 0;
          continue;
        }
        // THE one and only mirror flip: it matches the CSS scaleX(-1) on <video>.
        const px = disp.w - (lm.x * renderedW + offX);
        const py = lm.y * renderedH + offY;
        p.x = px;
        p.y = disp.h - py; // three is y-up, the video frame is y-down
        p.v = lm.visibility;
      }
    }

    // --- bones ---
    for (let i = 0; i < POSE_CONNECTION_PAIRS.length; i++) {
      const line = lineRefs.current[i];
      if (!line) continue;
      const [a, b] = POSE_CONNECTION_PAIRS[i];
      const pa = projected[a];
      const pb = projected[b];
      const minVis = Math.min(pa.v, pb.v);
      if (minVis < VIS_GATE) {
        line.visible = false;
        continue;
      }
      line.visible = true;
      line.geometry.setPositions([pa.x, pa.y, 0, pb.x, pb.y, 0]);
      line.material.opacity = minVis;
    }

    // --- joints ---
    const joints = jointsRef.current;
    if (joints) {
      for (let i = 0; i < LANDMARK_COUNT; i++) {
        const p = projected[i];
        dummy.position.set(p.x, p.y, 1);
        dummy.scale.setScalar(p.v < VIS_GATE ? 0 : JOINT_RADIUS);
        dummy.updateMatrix();
        joints.setMatrixAt(i, dummy.matrix);
      }
      joints.instanceMatrix.needsUpdate = true;
    }

    // --- wrist trail anchors ---
    const lw = projected[L_WRIST];
    const rw = projected[R_WRIST];
    if (lw.v >= VIS_GATE && leftWristRef.current) {
      leftWristRef.current.position.set(lw.x, lw.y, 2);
      leftWristRef.current.updateMatrixWorld();
    }
    if (rw.v >= VIS_GATE && rightWristRef.current) {
      rightWristRef.current.position.set(rw.x, rw.y, 2);
      rightWristRef.current.updateMatrixWorld();
    }

    // Mount the trails only once the anchors actually sit on the wrists —
    // otherwise their history seeds at the origin and the first frame whips a
    // ribbon across the whole stage.
    if (!trailsLiveRef.current && lw.v >= VIS_GATE && rw.v >= VIS_GATE) {
      trailsLiveRef.current = true;
      setTrailsLive(true);
    }
  });

  return (
    <>
      {/*
        Bones. Deliberately NOT given a `visible={false}` initial prop: drei's
        <Line> spreads rest props onto BOTH the Line2 object and its material,
        and the renderer skips any object whose *material* is invisible — so
        material.visible would latch false and the per-frame `line.visible = true`
        below could never undo it. useFrame runs before the first render, so the
        placeholder points are never actually shown.
      */}
      {POSE_CONNECTION_PAIRS.map((pair, i) => (
        <Line
          key={`${pair[0]}-${pair[1]}`}
          ref={(el: unknown) => {
            lineRefs.current[i] = el as LineHandle | null;
          }}
          points={[
            [0, 0, 0],
            [1, 0, 0],
          ]}
          color={BONE_COLOR}
          lineWidth={3}
          worldUnits={false}
          transparent
          opacity={1}
          toneMapped={false}
          frustumCulled={false}
        />
      ))}

      <instancedMesh
        ref={jointsRef}
        args={[undefined, undefined, LANDMARK_COUNT]}
        frustumCulled={false}
      >
        <sphereGeometry args={[1, 12, 12]} />
        <meshBasicMaterial color={jointColor} toneMapped={false} transparent opacity={0.95} />
      </instancedMesh>

      {/* Invisible anchors the wrist ribbons follow. */}
      <mesh ref={leftWristRef} visible={false} frustumCulled={false}>
        <sphereGeometry args={[1, 4, 3]} />
        <meshBasicMaterial />
      </mesh>
      <mesh ref={rightWristRef} visible={false} frustumCulled={false}>
        <sphereGeometry args={[1, 4, 3]} />
        <meshBasicMaterial />
      </mesh>

      {trailsLive && (
        <>
          <Trail
            target={leftWristRef}
            width={2}
            length={6}
            color={BONE_COLOR}
            attenuation={(w: number) => w * 0.8}
          />
          <Trail
            target={rightWristRef}
            width={2}
            length={6}
            color={BONE_COLOR}
            attenuation={(w: number) => w * 0.8}
          />
        </>
      )}
    </>
  );
}

/**
 * Transparent WebGL layer composited over the mirrored <video>.
 *
 * This canvas holds the only EffectComposer on the entire page — the VRAM
 * budget leaves ~1.7GB beside the VLM, so a second bloom pass anywhere else is
 * not affordable. It also unmounts entirely when the camera is off and stops
 * rendering when scrolled out of view.
 */
export function SkeletonOverlay() {
  const videoEl = usePoseStore((s) => s.videoEl);
  const status = usePoseStore((s) => s.status);
  const hostRef = useRef<HTMLDivElement>(null);
  const [disp, setDisp] = useState<Dims>({ w: 0, h: 0 });
  const [video, setVideo] = useState<Dims>({ w: 0, h: 0 });
  const [onScreen, setOnScreen] = useState(true);

  // Stage size -> camera frustum.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const apply = (w: number, h: number) =>
      setDisp((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    apply(Math.round(host.clientWidth), Math.round(host.clientHeight));
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) apply(Math.round(rect.width), Math.round(rect.height));
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, []);

  // Intrinsic video size -> cover math. Cameras can renegotiate resolution
  // mid-stream, hence the 'resize' listener and not just loadedmetadata.
  useEffect(() => {
    if (!videoEl) return;
    const sync = () =>
      setVideo((prev) =>
        prev.w === videoEl.videoWidth && prev.h === videoEl.videoHeight
          ? prev
          : { w: videoEl.videoWidth, h: videoEl.videoHeight },
      );
    sync();
    videoEl.addEventListener('loadedmetadata', sync);
    videoEl.addEventListener('resize', sync);
    return () => {
      videoEl.removeEventListener('loadedmetadata', sync);
      videoEl.removeEventListener('resize', sync);
    };
  }, [videoEl]);

  // Scrolled away -> stop feeding the GPU.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const io = new IntersectionObserver(
      (entries) => setOnScreen(entries[0]?.isIntersecting ?? true),
      { threshold: 0 },
    );
    io.observe(host);
    return () => io.disconnect();
  }, []);

  const ready = status === 'running' && disp.w > 0 && disp.h > 0 && video.w > 0 && video.h > 0;

  return (
    <div ref={hostRef} className="pointer-events-none absolute inset-0">
      {ready && (
        <Canvas
          flat
          orthographic
          gl={{ alpha: true, antialias: false }}
          dpr={Math.min(typeof window === 'undefined' ? 1 : window.devicePixelRatio, 1.5)}
          camera={{ manual: true, position: [0, 0, 10], near: -1000, far: 1000 }}
          frameloop={onScreen ? 'always' : 'never'}
          style={{ position: 'absolute', inset: 0 }}
        >
          <OrthoRig w={disp.w} h={disp.h} />
          <PoseScene disp={disp} video={video} />
          <EffectComposer multisampling={0}>
            <Bloom luminanceThreshold={1} luminanceSmoothing={0.9} height={300} />
          </EffectComposer>
        </Canvas>
      )}
    </div>
  );
}
