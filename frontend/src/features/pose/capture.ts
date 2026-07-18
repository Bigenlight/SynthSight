import { usePoseStore } from './poseStore';

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read frame blob'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Grab the CURRENT webcam frame as a JPEG data URI.
 *
 * Deliberately pull-based and one-shot: the chat sends exactly one frame per
 * turn, captured at send time. Nothing streams video off this machine, and
 * nothing is captured unless a user action asks for it.
 *
 * The frame is downscaled to `maxSide` on the long edge before encoding — a
 * 768px image costs ~590 prompt tokens against the VLM's 4096-token context,
 * and a full 1280x720 frame would blow that budget for no visible gain.
 *
 * @returns 'data:image/jpeg;base64,...' or null when no live stream exists.
 */
export async function captureFrameDataUri(maxSide = 768, quality = 0.8): Promise<string | null> {
  const video = usePoseStore.getState().videoEl;
  if (!video || !video.srcObject) return null;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const scale = Math.min(1, maxSide / Math.max(vw, vh));
  const rw = Math.max(1, Math.round(vw * scale));
  const rh = Math.max(1, Math.round(vh * scale));

  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(video, {
      resizeWidth: rw,
      resizeHeight: rh,
      resizeQuality: 'medium',
    });

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(rw, rh);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, rw, rh);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      return await blobToDataUri(blob);
    }

    // Fallback for engines without OffscreenCanvas.convertToBlob.
    const canvas = document.createElement('canvas');
    canvas.width = rw;
    canvas.height = rh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, rw, rh);
    return canvas.toDataURL('image/jpeg', quality);
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}
