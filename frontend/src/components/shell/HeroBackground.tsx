import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * A single fullscreen fragment shader: three slowly drifting radial blobs
 * (electric violet, mint, surface) over the void background, warped by four
 * octaves of cheap value noise.
 *
 * VRAM discipline: exactly one WebGL context, no postprocessing, no bloom, and
 * the render loop is hard-stopped (frameloop="never") the moment the hero
 * leaves the viewport — the pose section owns the only EffectComposer on the
 * page and needs every megabyte it can get.
 */

const VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  // The plane is authored in clip space (-1..1) so no camera is involved.
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
precision highp float;

varying vec2 vUv;

uniform float uTime;
uniform vec2 uResolution;

// Locked palette (sRGB literals — ShaderMaterial output is written to the
// framebuffer unconverted, so these land on screen exactly as specified).
const vec3 VOID_COL    = vec3(0.0392, 0.0392, 0.0588); // #0a0a0f
const vec3 SURFACE_COL = vec3(0.0706, 0.0706, 0.0941); // #121218
const vec3 ACCENT_COL  = vec3(0.4863, 0.3608, 1.0000); // #7c5cff
const vec3 MINT_COL    = vec3(0.2392, 0.8627, 0.5922); // #3ddc97

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// 4 octaves — enough for organic edges, cheap enough to stay off the VLM's back.
float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * valueNoise(p);
    p = p * 2.03 + vec2(11.7, 5.3);
    amp *= 0.5;
  }
  return v;
}

float blob(vec2 uv, vec2 center, float radius) {
  float d = distance(uv, center);
  return 1.0 - smoothstep(0.0, radius, d);
}

void main() {
  float aspect = uResolution.x / max(uResolution.y, 1.0);
  vec2 p = vec2(vUv.x * aspect, vUv.y);

  // Organic domain warp.
  float n1 = fbm(vUv * 2.6 + vec2(uTime * 0.045, uTime * 0.03));
  float n2 = fbm(vUv * 2.6 + vec2(7.31 - uTime * 0.038, 2.17 + uTime * 0.026));
  vec2 q = p + vec2(n1 - 0.5, n2 - 0.5) * 0.24;

  float t = uTime * 0.11;
  vec2 c1 = vec2(0.30 * aspect + 0.17 * sin(t * 0.90),        0.64 + 0.13 * cos(t * 0.70));
  vec2 c2 = vec2(0.76 * aspect + 0.15 * cos(t * 0.62 + 1.4),  0.33 + 0.16 * sin(t * 1.05));
  vec2 c3 = vec2(0.52 * aspect + 0.22 * sin(t * 0.44 + 2.0),  0.50 + 0.19 * cos(t * 0.51 + 1.0));

  float b1 = blob(q, c1, 0.62 * max(aspect, 1.0) * 0.8);
  float b2 = blob(q, c2, 0.54 * max(aspect, 1.0) * 0.8);
  float b3 = blob(q, c3, 0.78 * max(aspect, 1.0) * 0.8);

  b1 = pow(clamp(b1, 0.0, 1.0), 1.6);
  b2 = pow(clamp(b2, 0.0, 1.0), 1.7);
  b3 = pow(clamp(b3, 0.0, 1.0), 1.3);

  // Layered from the quietest colour up to the loudest.
  vec3 col = VOID_COL;
  col = mix(col, SURFACE_COL, b3 * 0.95);
  col = mix(col, MINT_COL,    b2 * 0.42);
  col = mix(col, ACCENT_COL,  b1 * 0.52);

  // A faint noise breakup so the gradient never bands on a 10-bit-less display.
  float grainless = (fbm(vUv * 6.0 + uTime * 0.02) - 0.5) * 0.018;
  col += grainless;

  // Vignette pulls attention to the wordmark.
  float vig = smoothstep(1.15, 0.35, distance(vUv, vec2(0.5)));
  col = mix(VOID_COL, col, 0.28 + 0.72 * vig);

  // Fade the bottom edge into the page background so the hero dissolves into
  // the next section instead of ending on a hard line.
  float alpha = smoothstep(0.0, 0.16, vUv.y) * smoothstep(1.0, 0.90, vUv.y);
  alpha = mix(0.55, 1.0, alpha);

  gl_FragColor = vec4(col, alpha);
}
`;

function GradientField({ paused }: { paused: boolean }) {
  const materialRef = useRef<THREE.ShaderMaterial>(null);
  const size = useThree((s) => s.size);

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
    }),
    [],
  );

  useEffect(() => {
    uniforms.uResolution.value.set(size.width, size.height);
  }, [size.width, size.height, uniforms]);

  useFrame((_, delta) => {
    if (paused) return;
    // Clamp delta so a tab-restore doesn't teleport the animation.
    uniforms.uTime.value += Math.min(delta, 1 / 20);
  });

  return (
    <mesh frustumCulled={false}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={materialRef}
        uniforms={uniforms}
        vertexShader={VERTEX_SHADER}
        fragmentShader={FRAGMENT_SHADER}
        transparent
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  );
}

export function HeroBackground() {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);

  // Kill the render loop the instant the hero scrolls away.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setVisible(entry.isIntersecting);
      },
      { threshold: 0.01 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  // Also stop when the tab is hidden.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) setVisible(false);
      else if (wrapperRef.current) {
        const r = wrapperRef.current.getBoundingClientRect();
        setVisible(r.bottom > 0 && r.top < window.innerHeight);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReducedMotion(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);

  const dpr = useMemo(
    () => Math.min(typeof window === 'undefined' ? 1 : window.devicePixelRatio, 1.5),
    [],
  );

  // Reduced motion still gets one rendered frame, just no animation.
  const frameloop: 'always' | 'demand' | 'never' = visible
    ? reducedMotion
      ? 'demand'
      : 'always'
    : 'never';

  return (
    <div ref={wrapperRef} className="absolute inset-0" aria-hidden="true">
      <Canvas
        gl={{ alpha: true, antialias: false, powerPreference: 'low-power' }}
        dpr={dpr}
        frameloop={frameloop}
        onCreated={({ gl }) => {
          gl.setClearAlpha(0);
        }}
        style={{ position: 'absolute', inset: 0 }}
      >
        <GradientField paused={reducedMotion} />
      </Canvas>
      {/* Soft dissolve into the page background beneath the hero. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-void" />
    </div>
  );
}

export default HeroBackground;
