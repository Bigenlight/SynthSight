/**
 * Canonical BlazePose (MediaPipe PoseLandmarker) topology.
 *
 * `LANDMARK_NAMES[i]` is the human-readable name of landmark index `i` as
 * emitted by @mediapipe/tasks-vision PoseLandmarker (33 landmarks, full body).
 * Left/right are ANATOMICAL (the tracked person's own left/right), not screen
 * sides — which is why they stay correct under the mirrored video preview.
 */
export const LANDMARK_NAMES: string[] = [
  'nose',
  'left_eye_inner',
  'left_eye',
  'left_eye_outer',
  'right_eye_inner',
  'right_eye',
  'right_eye_outer',
  'left_ear',
  'right_ear',
  'mouth_left',
  'mouth_right',
  'left_shoulder',
  'right_shoulder',
  'left_elbow',
  'right_elbow',
  'left_wrist',
  'right_wrist',
  'left_pinky',
  'right_pinky',
  'left_index',
  'right_index',
  'left_thumb',
  'right_thumb',
  'left_hip',
  'right_hip',
  'left_knee',
  'right_knee',
  'left_ankle',
  'right_ankle',
  'left_heel',
  'right_heel',
  'left_foot_index',
  'right_foot_index',
];

/** Bone list: pairs of landmark indices that get drawn as skeleton segments. */
export const POSE_CONNECTION_PAIRS: [number, number][] = [
  // torso
  [11, 12],
  [11, 23],
  [12, 24],
  [23, 24],
  // arms
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  // legs
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  // left hand
  [15, 17],
  [17, 19],
  [15, 19],
  [15, 21],
  // right hand
  [16, 18],
  [18, 20],
  [16, 20],
  [16, 22],
  // left foot
  [27, 29],
  [29, 31],
  [27, 31],
  // right foot
  [28, 30],
  [30, 32],
  [28, 32],
];

/** Index lookup by canonical name, e.g. LANDMARK_INDEX.left_wrist === 15. */
export const LANDMARK_INDEX: Record<string, number> = LANDMARK_NAMES.reduce(
  (acc, name, i) => {
    acc[name] = i;
    return acc;
  },
  {} as Record<string, number>,
);

/** Number of landmarks in the BlazePose full-body topology. */
export const LANDMARK_COUNT = LANDMARK_NAMES.length;
