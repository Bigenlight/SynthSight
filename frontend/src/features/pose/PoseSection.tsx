import { useCallback, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { GlassPanel, NeonButton, SectionHeading } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import { SkeletonOverlay } from './SkeletonOverlay';
import { usePoseStore, type PoseDelegate } from './poseStore';
import { usePoseTracker } from './usePoseTracker';

const OUT_EXPO = EASES.outExpo as unknown as [number, number, number, number];

const DELEGATES: { value: PoseDelegate; label: string; hint: string }[] = [
  { value: 'GPU', label: 'GPU · quality', hint: 'WebGL delegate, full landmark model' },
  { value: 'CPU', label: 'CPU · compat', hint: 'WASM delegate, lite model — frees GPU memory' },
];

function StatusChip({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <div
      title={title}
      className="glass rounded-full px-3 py-1.5 font-sans text-[0.7rem] tracking-wide text-muted"
    >
      {children}
    </div>
  );
}

export function PoseSection() {
  const status = usePoseStore((s) => s.status);
  const errorMsg = usePoseStore((s) => s.errorMsg);
  const fps = usePoseStore((s) => s.fps);
  const delegate = usePoseStore((s) => s.delegate);
  const setDelegate = usePoseStore((s) => s.setDelegate);
  const { start, stop } = usePoseTracker();

  // Registering the element in the store (rather than holding it in a local ref)
  // is what lets capture.ts and the overlay reach the live frame without props.
  const registerVideo = useCallback((el: HTMLVideoElement | null) => {
    usePoseStore.getState().setVideoEl(el);
  }, []);

  const isRunning = status === 'running';
  const isStarting = status === 'starting';
  const isFailed = status === 'denied' || status === 'error';

  return (
    <section id="pose" className="relative flex min-h-screen flex-col justify-center px-6 py-24">
      <div className="mx-auto w-full max-w-[1200px]">
        <SectionHeading
          eyebrow="REALTIME · IN-BROWSER · 33 KEYPOINTS"
          title="The machine sees you move"
          description="MediaPipe's BlazePose runs on your own GPU through WebGL — no frame ever leaves this machine. Thirty-three landmarks, One-Euro smoothed, driven by the video's own frame callback and drawn as light."
        />

        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: DUR.section, ease: OUT_EXPO }}
          className="mt-12"
        >
          <div className="relative aspect-video w-full overflow-hidden rounded-2xl border border-line bg-surface">
            <video
              ref={registerVideo}
              autoPlay
              playsInline
              muted
              className="absolute inset-0 h-full w-full object-cover"
              style={{ transform: 'scaleX(-1)' }}
            />

            <SkeletonOverlay />

            {/* Idle */}
            {status === 'idle' && (
              <div className="absolute inset-0 grid place-items-center bg-void/70 px-6 text-center">
                <div className="flex flex-col items-center gap-5">
                  <p className="max-w-md font-sans text-[var(--fs-body)] text-muted">
                    Turn on the camera to hand the page a body to track. The stream stays in this tab.
                  </p>
                  <NeonButton onClick={() => void start()}>Start camera</NeonButton>
                </div>
              </div>
            )}

            {/* Starting */}
            {isStarting && (
              <div className="absolute inset-0 grid place-items-center bg-void/70 px-6 text-center">
                <div className="flex flex-col items-center gap-4">
                  <div className="h-8 w-8 animate-spin rounded-full border-2 border-line border-t-accent" />
                  <p className="font-sans text-[var(--fs-sm)] text-muted">
                    Opening the camera and loading the pose model…
                  </p>
                </div>
              </div>
            )}

            {/* Denied / error */}
            {isFailed && (
              <div className="absolute inset-0 grid place-items-center bg-void/80 px-6">
                <GlassPanel className="max-w-lg p-6 text-center">
                  <p className="font-display text-[var(--fs-h3)] text-ink">
                    {status === 'denied' ? 'Camera blocked' : 'Camera unavailable'}
                  </p>
                  <p className="mt-3 font-sans text-[var(--fs-sm)] text-rose">{errorMsg}</p>
                  <div className="mt-6 flex justify-center">
                    <NeonButton onClick={() => void start()}>Try again</NeonButton>
                  </div>
                </GlassPanel>
              </div>
            )}

            {/* Live chrome */}
            {isRunning && (
              <>
                <div className="absolute left-4 top-4 flex gap-2">
                  <StatusChip title="Pose inferences per second">
                    <span className="text-mint">{fps}</span>
                    <span className="ml-1">fps</span>
                  </StatusChip>
                  <StatusChip title="Landmarks tracked per frame">33 keypoints</StatusChip>
                </div>

                <div className="absolute right-4 top-4 flex items-center gap-1 rounded-full border border-line bg-void/60 p-1">
                  {DELEGATES.map((d) => (
                    <button
                      key={d.value}
                      type="button"
                      title={d.hint}
                      onClick={() => setDelegate(d.value)}
                      className={`rounded-full px-3 py-1 font-sans text-[0.7rem] tracking-wide transition-[color,background-color] duration-200 ${
                        delegate === d.value
                          ? 'bg-accent text-white'
                          : 'text-muted hover:text-ink'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>

                <div className="absolute bottom-4 right-4">
                  <button
                    type="button"
                    onClick={stop}
                    aria-label="Stop camera"
                    className="glass flex items-center gap-2 rounded-full border border-rose/60 px-4 py-1.5 font-sans text-[0.7rem] tracking-wide text-rose shadow-[0_0_0_1px_rgba(0,0,0,0.25)] transition-[color,border-color,background-color] duration-200 hover:border-rose hover:bg-rose/15 hover:text-white"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      className="h-3.5 w-3.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      {/* camera body + lens, with a slash through it = camera off */}
                      <path d="M2 8.5A1.5 1.5 0 0 1 3.5 7h3l1.2-1.6a1 1 0 0 1 .8-.4h5a1 1 0 0 1 .8.4L15.5 7h3A1.5 1.5 0 0 1 20 8.5" />
                      <path d="M20 12v4.5A1.5 1.5 0 0 1 18.5 18h-13A1.5 1.5 0 0 1 4 16.5" />
                      <line x1="3" y1="3" x2="21" y2="21" />
                    </svg>
                    Stop camera
                  </button>
                </div>
              </>
            )}
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-80px' }}
          transition={{ duration: DUR.panel, ease: OUT_EXPO, delay: 0.1 }}
          className="mt-8 grid gap-4 md:grid-cols-3"
        >
          <GlassPanel className="p-5">
            <p className="font-display text-[var(--fs-sm)] uppercase tracking-[0.2em] text-accent">
              Zero round-trips
            </p>
            <p className="mt-2 font-sans text-[var(--fs-sm)] text-muted">
              Inference is scheduled by the video element itself, so the skeleton is never a frame
              behind the picture and nothing waits on a network hop.
            </p>
          </GlassPanel>
          <GlassPanel className="p-5">
            <p className="font-display text-[var(--fs-sm)] uppercase tracking-[0.2em] text-accent">
              One-Euro smoothing
            </p>
            <p className="mt-2 font-sans text-[var(--fs-sm)] text-muted">
              Ninety-nine adaptive low-pass filters — one per coordinate — drop the jitter while you
              hold still and get out of the way the instant you move.
            </p>
          </GlassPanel>
          <GlassPanel className="p-5">
            <p className="font-display text-[var(--fs-sm)] uppercase tracking-[0.2em] text-accent">
              Shared with the model
            </p>
            <p className="mt-2 font-sans text-[var(--fs-sm)] text-muted">
              This pose is handed to the chat below as named coordinates and a plain-English posture
              note — the vision model reads your body as text, not guesswork.
            </p>
          </GlassPanel>
        </motion.div>
      </div>
    </section>
  );
}
