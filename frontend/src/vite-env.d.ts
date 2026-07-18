/// <reference types="vite/client" />

/*
 * requestVideoFrameCallback is shipped in every engine we target (Chrome 83+,
 * Safari 15.4+, Firefox 132+) but TypeScript's lib.dom still does not declare
 * it. The pose tracker drives inference off it — without these declarations
 * `tsc -b` fails and takes `npm run build` with it.
 *
 * Spec: https://wicg.github.io/video-rvfc/
 */

interface VideoFrameCallbackMetadata {
  /** DOMHighResTimeStamp at which the UA submitted the frame for composition. */
  presentationTime: DOMHighResTimeStamp;
  /** Estimated DOMHighResTimeStamp at which the UA expects the frame to be visible. */
  expectedDisplayTime: DOMHighResTimeStamp;
  /** Coded width of the frame in px. */
  width: number;
  /** Coded height of the frame in px. */
  height: number;
  /** Presentation timestamp, in seconds, of the frame in the media timeline. */
  mediaTime: number;
  /** Count of frames submitted for composition since the last reset. */
  presentedFrames: number;
  /** Elapsed processing time, in seconds, for this frame. */
  processingDuration?: number;
  /** WebRTC only: capture time of the frame. */
  captureTime?: DOMHighResTimeStamp;
  /** WebRTC only: time the frame was received by the platform. */
  receiveTime?: DOMHighResTimeStamp;
  /** WebRTC only: RTP timestamp of the frame. */
  rtpTimestamp?: number;
}

type VideoFrameRequestCallback = (
  now: DOMHighResTimeStamp,
  metadata: VideoFrameCallbackMetadata,
) => void;

interface HTMLVideoElement {
  /** Schedules `callback` to run when a new video frame is presented. Returns a
   *  handle for cancelVideoFrameCallback. Must be re-armed each frame. */
  requestVideoFrameCallback(callback: VideoFrameRequestCallback): number;
  /** Cancels a pending requestVideoFrameCallback. */
  cancelVideoFrameCallback(handle: number): void;
}
