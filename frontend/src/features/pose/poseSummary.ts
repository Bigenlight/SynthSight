import { LANDMARK_INDEX, LANDMARK_NAMES } from './connections';
import { getLatestPose, type PoseLandmark } from './poseStore';

export interface NamedLandmark {
  name: string;
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface PoseSummary {
  landmarks: NamedLandmark[];
  summary: string;
}

/** A pose older than this is not worth describing to the model. */
const STALE_MS = 1000;
/** Below this confidence a joint is treated as unobserved. */
const VIS_GATE = 0.5;

const NOSE = LANDMARK_INDEX.nose;
const L_SHOULDER = LANDMARK_INDEX.left_shoulder;
const R_SHOULDER = LANDMARK_INDEX.right_shoulder;
const L_WRIST = LANDMARK_INDEX.left_wrist;
const R_WRIST = LANDMARK_INDEX.right_wrist;
const L_HIP = LANDMARK_INDEX.left_hip;
const R_HIP = LANDMARK_INDEX.right_hip;

type ArmState = 'raised' | 'extended' | 'down';

function seen(lms: PoseLandmark[], i: number): PoseLandmark | null {
  const lm = lms[i];
  if (!lm || lm.visibility < VIS_GATE) return null;
  return lm;
}

function midpoint(a: PoseLandmark, b: PoseLandmark): { x: number; y: number } {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/**
 * Arm posture from the wrist's placement relative to its own shoulder.
 * Normalized frame: y grows DOWNWARD, so "above the shoulder" is a smaller y.
 */
function armState(wrist: PoseLandmark | null, shoulder: PoseLandmark | null): ArmState | null {
  if (!wrist || !shoulder) return null;
  if (wrist.y < shoulder.y - 0.05) return 'raised';
  if (Math.abs(wrist.x - shoulder.x) > 0.15) return 'extended';
  return 'down';
}

function capitalize(s: string): string {
  return s.length === 0 ? s : s[0].toUpperCase() + s.slice(1);
}

/**
 * Serialize the latest tracked pose for the VLM: named keypoints plus a short
 * English posture description.
 *
 * Feeding the model a sentence like "left arm raised, leaning right" is far
 * more reliable than hoping it infers skeleton state from a 768px JPEG, and it
 * costs a handful of tokens instead of hundreds.
 *
 * Frame convention: x is MIRRORED (1 - raw) so the coordinates match the
 * mirrored preview the user is looking at — a joint on the user's left has a
 * small x, exactly as they see it. left_/right_ names remain anatomical (the
 * user's own left/right), which agrees with the mirrored view.
 *
 * @returns null when there is no pose, or the newest one is >1s stale.
 */
export function buildPoseSummary(): PoseSummary | null {
  const frame = getLatestPose();
  if (!frame) return null;
  if (performance.now() - frame.t > STALE_MS) return null;

  const lms = frame.landmarks;
  if (!lms || lms.length === 0) return null;

  const landmarks: NamedLandmark[] = LANDMARK_NAMES.map((name, i) => {
    const lm = lms[i];
    return {
      name,
      x: lm ? 1 - lm.x : 0,
      y: lm ? lm.y : 0,
      z: lm ? lm.z : 0,
      visibility: lm ? lm.visibility : 0,
    };
  });

  const lShoulder = seen(lms, L_SHOULDER);
  const rShoulder = seen(lms, R_SHOULDER);
  const lHip = seen(lms, L_HIP);
  const rHip = seen(lms, R_HIP);
  const nose = seen(lms, NOSE);

  const sentences: string[] = [];

  // --- 1. Presence and framing -------------------------------------------
  const anchors: { x: number; y: number }[] = [];
  if (lShoulder && rShoulder) anchors.push(midpoint(lShoulder, rShoulder));
  if (lHip && rHip) anchors.push(midpoint(lHip, rHip));

  if (anchors.length === 0) {
    sentences.push('One person is partially visible; the torso is out of frame or occluded.');
  } else {
    const centerX = anchors.reduce((sum, p) => sum + p.x, 0) / anchors.length;
    // Mirror into the user's own view before naming a side.
    const screenX = 1 - centerX;
    const framing =
      screenX < 0.4 ? 'toward the left of frame' : screenX > 0.6 ? 'toward the right of frame' : 'centered';
    sentences.push(`One person visible, ${framing}.`);
  }

  // --- 2. Arms ------------------------------------------------------------
  const left = armState(seen(lms, L_WRIST), lShoulder);
  const right = armState(seen(lms, R_WRIST), rShoulder);
  const armParts: string[] = [];
  armParts.push(left ? `left arm ${left}` : 'left arm not visible');
  armParts.push(right ? `right arm ${right}` : 'right arm not visible');
  sentences.push(`${capitalize(armParts.join(', '))}.`);

  // --- 3. Posture ---------------------------------------------------------
  const postureParts: string[] = [];
  const hipMid = lHip && rHip ? midpoint(lHip, rHip) : null;
  const shoulderMid = lShoulder && rShoulder ? midpoint(lShoulder, rShoulder) : null;

  if (hipMid && hipMid.y > 0.75) postureParts.push('Crouching low');
  else if (hipMid || shoulderMid) postureParts.push('Standing upright');

  if (shoulderMid && hipMid) {
    // +x in the raw frame is the person's own left (they face the camera), so a
    // positive shoulder-minus-hip offset means they lean to their own left.
    const dx = shoulderMid.x - hipMid.x;
    if (dx > 0.05) postureParts.push('leaning left');
    else if (dx < -0.05) postureParts.push('leaning right');
  }

  if (lShoulder && rShoulder && Math.abs(lShoulder.x - rShoulder.x) > 0.45) {
    postureParts.push('close to the camera');
  }

  if (nose && shoulderMid) {
    postureParts.push(
      Math.abs(nose.x - shoulderMid.x) < 0.08 ? 'facing the camera' : 'head turned to one side',
    );
  }

  if (postureParts.length > 0) sentences.push(`${postureParts.join(', ')}.`);

  return { landmarks, summary: sentences.join(' ') };
}
