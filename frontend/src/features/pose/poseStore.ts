import { create } from 'zustand';

export type PoseStatus = 'idle' | 'starting' | 'running' | 'denied' | 'error';
export type PoseDelegate = 'GPU' | 'CPU';

export interface PoseLandmark {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

/**
 * One smoothed inference result. `landmarks` are normalized to the video frame
 * (x,y in [0,1], origin top-left, y grows downward; z is depth relative to the
 * hip midpoint). `worldLandmarks` are metric-ish coordinates in metres with the
 * hip midpoint at the origin. `t` is a performance.now() timestamp.
 */
export interface PoseFrame {
  landmarks: PoseLandmark[];
  worldLandmarks: PoseLandmark[];
  t: number;
}

/* ------------------------------------------------------------------ *
 * Frame-rate channel.
 *
 * Pose results arrive at ~30Hz. Pushing them through React state would
 * re-render the whole section 30x/sec, so they live in a plain module
 * variable that the r3f render loop and the capture/summary helpers read
 * synchronously. React state is reserved for things that change at human
 * speed (status, fps readout, delegate).
 * ------------------------------------------------------------------ */
let latestPose: PoseFrame | null = null;

/** Latest smoothed pose, or null if nothing has been tracked yet. */
export function getLatestPose(): PoseFrame | null {
  return latestPose;
}

/** Internal: called by the tracker loop. Not part of the public contract. */
export function setLatestPose(frame: PoseFrame | null): void {
  latestPose = frame;
}

export interface PoseState {
  status: PoseStatus;
  errorMsg: string | null;
  delegate: PoseDelegate;
  fps: number;
  videoEl: HTMLVideoElement | null;
  setVideoEl: (el: HTMLVideoElement | null) => void;
  setStatus: (s: PoseStatus) => void;
  setDelegate: (d: PoseDelegate) => void;
  setFps: (n: number) => void;
  setError: (msg: string | null) => void;
}

export const usePoseStore = create<PoseState>((set) => ({
  status: 'idle',
  errorMsg: null,
  delegate: 'GPU',
  fps: 0,
  videoEl: null,
  setVideoEl: (el) => set({ videoEl: el }),
  setStatus: (status) => set(status === 'running' || status === 'starting' ? { status, errorMsg: null } : { status }),
  setDelegate: (delegate) => set({ delegate }),
  setFps: (fps) => set({ fps }),
  setError: (errorMsg) => set({ errorMsg }),
}));
