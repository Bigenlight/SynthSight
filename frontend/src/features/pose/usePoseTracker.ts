import { useCallback, useEffect, useRef } from 'react';
import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { LANDMARK_COUNT } from './connections';
import { OneEuroBank } from './oneEuro';
import { setLatestPose, usePoseStore, type PoseDelegate, type PoseLandmark } from './poseStore';

/**
 * requestVideoFrameCallback is shipped in every current engine (Chrome 83+,
 * Safari 15.4+, Firefox 132+) but is not yet in TypeScript's DOM lib, so it is
 * described structurally here rather than by augmenting the global interface.
 */
type FrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const MODEL_FULL = '/mediapipe/pose_landmarker_full.task';
const MODEL_LITE = '/mediapipe/pose_landmarker_lite.task';
const WASM_ROOT = '/mediapipe/wasm';

/** The WASM fileset is ~10MB and delegate-independent — resolve it exactly once. */
let visionPromise: Promise<Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>> | null = null;
function resolveVision() {
  if (!visionPromise) {
    visionPromise = FilesetResolver.forVisionTasks(WASM_ROOT).catch((err) => {
      visionPromise = null;
      throw err;
    });
  }
  return visionPromise;
}

async function createLandmarker(delegate: PoseDelegate): Promise<PoseLandmarker> {
  const vision = await resolveVision();
  return PoseLandmarker.createFromOptions(vision, {
    baseOptions: {
      // The GPU delegate is WebGL under the hood; the CPU delegate pairs with the
      // lighter model so the compat path stays interactive.
      modelAssetPath: delegate === 'GPU' ? MODEL_FULL : MODEL_LITE,
      delegate,
    },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
}

function describeCameraError(err: unknown): { status: 'denied' | 'error'; message: string } {
  const name = err instanceof DOMException ? err.name : (err as { name?: string } | null)?.name;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return {
        status: 'denied',
        message: 'Camera denied — click the camera icon in the address bar, allow, and reload',
      };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return { status: 'error', message: 'No webcam detected' };
    case 'NotReadableError':
    case 'TrackStartError':
      return {
        status: 'error',
        message: 'Camera is in use by another app (Zoom/Teams/OBS) — close it and retry',
      };
    default: {
      const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
      return { status: 'error', message: `Could not start the camera${detail}` };
    }
  }
}

function emptyLandmark(): PoseLandmark {
  return { x: 0, y: 0, z: 0, visibility: 0 };
}

/**
 * Owns the webcam stream, the PoseLandmarker instance and the inference loop.
 * Results are smoothed with a 99-channel One-Euro bank (33 landmarks x/y/z) and
 * written to the module-level pose channel — never to React state at frame rate.
 */
export function usePoseTracker() {
  const delegate = usePoseStore((s) => s.delegate);

  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const rvfcHandleRef = useRef<number | null>(null);
  const rafHandleRef = useRef<number | null>(null);
  const runningRef = useRef(false);
  const lastTsRef = useRef(0);

  // 33 landmarks x 3 coordinates = 99 One-Euro filters.
  const filtersRef = useRef<OneEuroBank | null>(null);
  if (filtersRef.current === null) filtersRef.current = new OneEuroBank(LANDMARK_COUNT * 3);

  // Rolling fps counter, pushed to the store ~1Hz.
  const fpsCountRef = useRef(0);
  const fpsWindowStartRef = useRef(0);

  const processResult = useCallback((result: unknown, nowMs: number) => {
    // The shipped .d.ts says `poseLandmarks` / `poseWorldLandmarks`; the public
    // docs say `landmarks` / `worldLandmarks`. Cover both or pose silently
    // returns undefined.
    const r = result as Record<string, unknown>;
    const rawList = (r.poseLandmarks ?? r.landmarks) as PoseLandmark[][] | undefined;
    const worldList = (r.poseWorldLandmarks ?? r.worldLandmarks) as PoseLandmark[][] | undefined;

    const raw = rawList?.[0];
    if (!raw || raw.length === 0) {
      setLatestPose(null);
      filtersRef.current?.reset();
      return;
    }

    const bank = filtersRef.current!;
    const landmarks: PoseLandmark[] = new Array(LANDMARK_COUNT);
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const lm = raw[i];
      if (!lm) {
        landmarks[i] = emptyLandmark();
        continue;
      }
      landmarks[i] = {
        x: bank.filter(i * 3 + 0, lm.x, nowMs),
        y: bank.filter(i * 3 + 1, lm.y, nowMs),
        z: bank.filter(i * 3 + 2, lm.z ?? 0, nowMs),
        // Visibility is a confidence, not a coordinate — smoothing it would only
        // blur the gate that hides unreliable joints.
        visibility: lm.visibility ?? 1,
      };
    }

    const rawWorld = worldList?.[0];
    const worldLandmarks: PoseLandmark[] = new Array(LANDMARK_COUNT);
    for (let i = 0; i < LANDMARK_COUNT; i++) {
      const lm = rawWorld?.[i];
      worldLandmarks[i] = lm
        ? { x: lm.x, y: lm.y, z: lm.z ?? 0, visibility: lm.visibility ?? 1 }
        : emptyLandmark();
    }

    setLatestPose({ landmarks, worldLandmarks, t: nowMs });
  }, []);

  const tick = useCallback(() => {
    if (!runningRef.current) return;
    const video = usePoseStore.getState().videoEl as FrameCallbackVideo | null;
    const landmarker = landmarkerRef.current;

    if (video && landmarker && video.readyState >= 2 && video.videoWidth > 0) {
      // detectForVideo demands strictly increasing timestamps.
      let ts = performance.now();
      if (ts <= lastTsRef.current) ts = lastTsRef.current + 1;
      lastTsRef.current = ts;
      try {
        const result = landmarker.detectForVideo(video, ts);
        processResult(result, ts);
      } catch {
        // A single dropped inference (e.g. mid-delegate-swap) must not kill the
        // loop; the next frame re-arms below.
      }

      fpsCountRef.current += 1;
      const now = performance.now();
      if (fpsWindowStartRef.current === 0) fpsWindowStartRef.current = now;
      const elapsed = now - fpsWindowStartRef.current;
      if (elapsed >= 1000) {
        usePoseStore.getState().setFps(Math.round((fpsCountRef.current * 1000) / elapsed));
        fpsCountRef.current = 0;
        fpsWindowStartRef.current = now;
      }
    }

    // Re-arm.
    if (!runningRef.current) return;
    if (video && typeof video.requestVideoFrameCallback === 'function') {
      rvfcHandleRef.current = video.requestVideoFrameCallback(() => tick());
    } else {
      rafHandleRef.current = requestAnimationFrame(() => tick());
    }
  }, [processResult]);

  const stopLoop = useCallback(() => {
    runningRef.current = false;
    const video = usePoseStore.getState().videoEl as FrameCallbackVideo | null;
    if (rvfcHandleRef.current !== null) {
      video?.cancelVideoFrameCallback?.(rvfcHandleRef.current);
      rvfcHandleRef.current = null;
    }
    if (rafHandleRef.current !== null) {
      cancelAnimationFrame(rafHandleRef.current);
      rafHandleRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    stopLoop();
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    const { videoEl, setStatus, setFps } = usePoseStore.getState();
    if (videoEl) videoEl.srcObject = null;
    setLatestPose(null);
    filtersRef.current?.reset();
    fpsCountRef.current = 0;
    fpsWindowStartRef.current = 0;
    setFps(0);
    setStatus('idle');
  }, [stopLoop]);

  const start = useCallback(async () => {
    const store = usePoseStore.getState();
    if (store.status === 'starting' || store.status === 'running') return;
    store.setError(null);
    store.setStatus('starting');

    let stream: MediaStream;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('getUserMedia is unavailable — open this page over http://localhost, not a LAN IP');
      }
      // `ideal` only — `exact` throws OverconstrainedError on most webcams.
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
    } catch (err) {
      const { status, message } = describeCameraError(err);
      usePoseStore.getState().setError(message);
      usePoseStore.getState().setStatus(status);
      return;
    }
    streamRef.current = stream;

    const video = usePoseStore.getState().videoEl;
    if (!video) {
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      usePoseStore.getState().setError('The video surface is not mounted yet — retry in a moment');
      usePoseStore.getState().setStatus('error');
      return;
    }

    try {
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      if (video.readyState < 2) {
        await new Promise<void>((resolve) => {
          const onReady = () => {
            video.removeEventListener('loadeddata', onReady);
            resolve();
          };
          video.addEventListener('loadeddata', onReady);
        });
      }

      const current = usePoseStore.getState().delegate;
      landmarkerRef.current?.close();
      landmarkerRef.current = await createLandmarker(current);
    } catch (err) {
      stream.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      video.srcObject = null;
      const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
      usePoseStore.getState().setError(
        `Could not load the pose model${detail} — run \`npm run vendor\` so /mediapipe assets exist`,
      );
      usePoseStore.getState().setStatus('error');
      return;
    }

    filtersRef.current?.reset();
    lastTsRef.current = 0;
    fpsCountRef.current = 0;
    fpsWindowStartRef.current = 0;
    runningRef.current = true;
    usePoseStore.getState().setStatus('running');
    tick();
  }, [tick]);

  // Swap the landmarker in place when the quality/compat toggle flips.
  useEffect(() => {
    if (!runningRef.current) return;
    let cancelled = false;
    (async () => {
      let next: PoseLandmarker;
      try {
        next = await createLandmarker(delegate);
      } catch (err) {
        if (cancelled) return;
        const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
        usePoseStore.getState().setError(`Could not switch pose delegate${detail}`);
        return;
      }
      if (cancelled) {
        next.close();
        return;
      }
      const prev = landmarkerRef.current;
      landmarkerRef.current = next;
      lastTsRef.current = 0;
      filtersRef.current?.reset();
      prev?.close();
    })();
    return () => {
      cancelled = true;
    };
  }, [delegate]);

  // Release the camera and the WebGL/WASM graph when the section unmounts.
  useEffect(() => {
    return () => {
      runningRef.current = false;
      if (rafHandleRef.current !== null) cancelAnimationFrame(rafHandleRef.current);
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setLatestPose(null);
    };
  }, []);

  return { start, stop };
}
