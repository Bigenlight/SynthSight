import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Dropzone, GlassPanel, NeonButton, ScoreRing, SectionHeading } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import { postJudgeV1, postScoreV1 } from '../../lib/api';
import type { JudgeV1Response, ScoreV1Response } from '../../lib/api';
import { ScoreBreakdown, ScoreBreakdownSkeleton } from './ScoreBreakdown';
import { JudgeErrorPanel, JudgePanel, JudgePendingPanel } from './JudgePanel';

/** Mirrors backend settings.MAX_UPLOAD_BYTES — rejected client-side so we never spend a request. */
const MAX_UPLOAD_BYTES = 20_000_000;

function checkImageFile(file: File): string | null {
  if (file.type && !file.type.startsWith('image/')) {
    return `“${file.name}” is not an image — drop a PNG, JPEG or WebP.`;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return `“${file.name}” is ${(file.size / 1_000_000).toFixed(1)} MB. The limit is 20 MB — export it smaller and the pipeline stays in the millisecond range.`;
  }
  return null;
}

const V1_DIMENSION_LABELS: Record<string, string> = {
  composition: 'Composition',
  color_harmony: 'Color harmony',
  detail_craft: 'Detail & craft',
  balance_symmetry: 'Balance & symmetry',
  originality_impact: 'Originality & impact',
};

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong talking to the local backend.';
}

export function ScoreV1Section() {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [result, setResult] = useState<ScoreV1Response | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [judge, setJudge] = useState<JudgeV1Response | null>(null);
  const [judgePending, setJudgePending] = useState(false);
  const [judgeError, setJudgeError] = useState<string | null>(null);

  const objectUrlRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);
  const judgeInFlightRef = useRef(false);

  // Revoke the last preview blob URL when the section unmounts.
  useEffect(
    () => () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    },
    [],
  );

  const handleFile = useCallback((next: File) => {
    const problem = checkImageFile(next);
    if (problem) {
      setError(problem);
      return;
    }

    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const url = URL.createObjectURL(next);
    objectUrlRef.current = url;

    setError(null);
    setResult(null);
    setJudge(null);
    setJudgeError(null);
    setJudgePending(false);
    setPreviewUrl(url);
    setFile(next);
  }, []);

  // Score whenever a new file is accepted. Stale responses are dropped by id.
  useEffect(() => {
    if (!file) return;

    const id = requestIdRef.current + 1;
    requestIdRef.current = id;
    let cancelled = false;

    setPending(true);
    setError(null);

    postScoreV1(file)
      .then((res) => {
        if (cancelled || requestIdRef.current !== id) return;
        setResult(res);
      })
      .catch((err: unknown) => {
        if (cancelled || requestIdRef.current !== id) return;
        setError(errorMessage(err));
        setResult(null);
      })
      .finally(() => {
        if (cancelled || requestIdRef.current !== id) return;
        setPending(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file]);

  const askCritic = useCallback(async () => {
    if (!file || !result) return;
    if (judgeInFlightRef.current) return;
    setJudgePending(true);
    setJudgeError(null);
    setJudge(null);
    judgeInFlightRef.current = true;
    try {
      const verdict = await postJudgeV1(file, result);
      setJudge(verdict);
    } catch (err: unknown) {
      setJudgeError(errorMessage(err));
    } finally {
      judgeInFlightRef.current = false;
      setJudgePending(false);
    }
  }, [file, result]);

  return (
    <section id="score" className="relative min-h-screen w-full px-6 py-24 sm:py-32">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-14">
        <motion.div
          initial={{ opacity: 0, y: 32 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: DUR.section, ease: EASES.outExpo }}
        >
          <SectionHeading
            eyebrow="OPENCV · SCIKIT-IMAGE · 12 DETERMINISTIC METRICS"
            title="The mathematics of beauty"
            description="Drop any artwork. Twelve classical aesthetics measures — saliency composition, Matsuda color harmony, fractal dimension, Birkhoff order — computed in milliseconds on the CPU."
          />
        </motion.div>

        <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-14">
          {/* ── Input column ─────────────────────────────────────────── */}
          <motion.div
            className="flex flex-col gap-4 lg:sticky lg:top-28 lg:self-start"
            initial={{ opacity: 0, y: 32 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true, margin: '-100px' }}
            transition={{ duration: DUR.section, delay: 0.05, ease: EASES.outExpo }}
          >
            <Dropzone label="Drop an artwork" onFile={handleFile} previewUrl={previewUrl} />

            {error ? (
              <p
                role="alert"
                className="rounded-xl border border-rose/30 bg-rose/[0.08] px-4 py-3 text-sm text-rose"
              >
                {error}
              </p>
            ) : (
              <p className="text-xs text-muted">
                JPEG · PNG · WebP, up to 20 MB. The pixels never leave this machine — every metric
                is computed by the container on localhost.
              </p>
            )}

            {file ? (
              <p className="truncate text-xs text-muted" title={file.name}>
                <span className="text-ink">{file.name}</span>
                <span className="px-2 text-white/20">·</span>
                {(file.size / 1_000_000).toFixed(2)} MB
              </p>
            ) : null}
          </motion.div>

          {/* ── Results column ───────────────────────────────────────── */}
          <div className="flex min-h-[420px] flex-col gap-10">
            {pending ? <ScoreBreakdownSkeleton /> : null}

            {!pending && !result ? (
              <GlassPanel className="flex min-h-[420px] items-center justify-center p-10">
                <p className="max-w-sm text-center text-sm text-muted">
                  Twelve numbers are waiting. Drop an image and the saliency map, the hue
                  histogram, the box-counting fit and nine more resolve in under a second.
                </p>
              </GlassPanel>
            ) : null}

            {!pending && result ? (
              <>
                <motion.div
                  className="flex flex-col items-center gap-6 sm:flex-row sm:items-center sm:gap-8"
                  initial={{ opacity: 0, scale: 0.94 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: DUR.panel, ease: EASES.outExpo }}
                >
                  <div className="shrink-0">
                    <ScoreRing value={clamp01to100(result.composite)} label="composite" size={180} />
                  </div>
                  <div className="flex flex-col gap-2">
                    <h3 className="font-display text-[length:var(--fs-h3)] font-medium text-ink">
                      Weighted mean over applicable metrics
                    </h3>
                    <p className="max-w-prose text-sm text-muted">
                      Every metric carries a locked weight. Anything the pipeline flags as not
                      applicable — hue harmony on a monochrome piece, composition targeting on a
                      flat texture — is dropped and the remaining weights are renormalised, so the
                      composite never punishes an image for a question that does not apply to it.
                    </p>
                  </div>
                </motion.div>

                <ScoreBreakdown metrics={result.metrics} weights={result.weights} />

                <div className="flex flex-col gap-6 border-t border-line pt-8">
                  {!judge && !judgePending ? (
                    <div className="flex flex-col items-start gap-3">
                      <NeonButton onClick={askCritic} disabled={judgePending}>
                        Ask the AI critic
                      </NeonButton>
                      <p className="max-w-prose text-xs text-muted">
                        The numbers above are instruments. Now let an 8-billion-parameter vision
                        model look at the same image and tell you where the instruments are wrong.
                      </p>
                    </div>
                  ) : null}

                  {judgePending ? (
                    <JudgePendingPanel note="The AI critic takes about 10 seconds — Qwen3-VL-8B reads the image and all twelve instrument readings before it writes a verdict." />
                  ) : null}

                  {judgeError && !judgePending ? (
                    <JudgeErrorPanel message={judgeError} onRetry={askCritic} />
                  ) : null}

                  {judge && !judgePending ? (
                    <>
                      <JudgePanel judge={judge} dimensionLabels={V1_DIMENSION_LABELS} />
                      <div>
                        <NeonButton variant="ghost" onClick={askCritic} disabled={judgePending}>
                          Ask again
                        </NeonButton>
                      </div>
                    </>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

function clamp01to100(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}
