import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Dropzone, GlassPanel, NeonButton, ScoreRing } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import { postJudgeV2, postScoreV2 } from '../../lib/api';
import type { JudgeV2Response, ScoreV2Response } from '../../lib/api';
import { Shimmer } from './ScoreBreakdown';
import { JudgeErrorPanel, JudgePanel, JudgePendingPanel } from './JudgePanel';

/** Mirrors backend settings.MAX_UPLOAD_BYTES — rejected client-side so we never spend a request. */
const MAX_UPLOAD_BYTES = 20_000_000;

function checkImageFile(file: File): string | null {
  if (file.type && !file.type.startsWith('image/')) {
    return `“${file.name}” is not an image — drop a PNG, JPEG or WebP.`;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return `“${file.name}” is ${(file.size / 1_000_000).toFixed(1)} MB. The limit is 20 MB — export it smaller.`;
  }
  return null;
}

type AxisKey = 'structure' | 'perceptual' | 'semantic' | 'shape';

const AXIS_ORDER: readonly AxisKey[] = ['structure', 'perceptual', 'semantic', 'shape'];

const AXIS_LABELS: Record<AxisKey, string> = {
  structure: 'Structure',
  perceptual: 'Perceptual',
  semantic: 'Semantic',
  shape: 'Shape',
};

const AXIS_ALGO: Record<AxisKey, string> = {
  structure: 'SSIM',
  perceptual: 'LPIPS · AlexNet',
  semantic: 'CLIP ViT-B-32',
  shape: 'Chamfer + Hausdorff',
};

/** Semantic carries the 0.40 weight — it gets the mint treatment. */
const AXIS_COLOR: Record<AxisKey, string> = {
  structure: '#7c5cff',
  perceptual: '#7c5cff',
  semantic: '#3ddc97',
  shape: '#7c5cff',
};

const FALLBACK_WEIGHTS: Record<AxisKey, number> = {
  structure: 0.15,
  perceptual: 0.2,
  semantic: 0.4,
  shape: 0.25,
};

const V2_DIMENSION_LABELS: Record<string, string> = {
  subject_fidelity: 'Subject fidelity',
  proportion_accuracy: 'Proportions',
  color_tonal_fidelity: 'Color & tone',
  detail_translation: 'Detail translation',
  overall_likeness: 'Overall likeness',
};

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return 'Something went wrong talking to the local backend.';
}

function clamp01to100(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
}

function formatRaw(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  if (magnitude === 0) return '0';
  if (magnitude >= 100) return value.toFixed(0);
  if (magnitude >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

/** Loading state for the four-axis row. */
function CompareSkeleton() {
  return (
    <div className="flex flex-col gap-10" role="status" aria-label="Measuring similarity">
      <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
        {AXIS_ORDER.map((axis) => (
          <div key={axis} className="flex flex-col items-center gap-3">
            <Shimmer className="h-[120px] w-[120px]" radius="9999px" />
            <Shimmer className="h-3 w-16" />
            <Shimmer className="h-2 w-10" />
          </div>
        ))}
      </div>
      <div className="flex flex-col items-center gap-3">
        <Shimmer className="h-10 w-40" />
        <Shimmer className="h-3 w-56" />
      </div>
      <span className="sr-only">
        Running SSIM, LPIPS, CLIP and contour matching on the CPU — the first call also loads the
        torch models…
      </span>
    </div>
  );
}

/**
 * The comparison lab: reference photo on the left, rendition on the right, four
 * independent similarity axes underneath, and a VLM that gets the last word.
 */
export function CompareView() {
  const [reference, setReference] = useState<File | null>(null);
  const [rendition, setRendition] = useState<File | null>(null);
  const [referenceUrl, setReferenceUrl] = useState<string | null>(null);
  const [renditionUrl, setRenditionUrl] = useState<string | null>(null);

  const [result, setResult] = useState<ScoreV2Response | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [judge, setJudge] = useState<JudgeV2Response | null>(null);
  const [judgePending, setJudgePending] = useState(false);
  const [judgeError, setJudgeError] = useState<string | null>(null);

  const refUrlRef = useRef<string | null>(null);
  const rendUrlRef = useRef<string | null>(null);
  const requestIdRef = useRef(0);
  const judgeInFlightRef = useRef(false);

  useEffect(
    () => () => {
      if (refUrlRef.current) URL.revokeObjectURL(refUrlRef.current);
      if (rendUrlRef.current) URL.revokeObjectURL(rendUrlRef.current);
      refUrlRef.current = null;
      rendUrlRef.current = null;
    },
    [],
  );

  const accept = useCallback((slot: 'reference' | 'rendition', next: File) => {
    const problem = checkImageFile(next);
    if (problem) {
      setError(problem);
      return;
    }

    const urlRef = slot === 'reference' ? refUrlRef : rendUrlRef;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(next);
    urlRef.current = url;

    setError(null);
    setResult(null);
    setJudge(null);
    setJudgeError(null);
    setJudgePending(false);

    if (slot === 'reference') {
      setReferenceUrl(url);
      setReference(next);
    } else {
      setRenditionUrl(url);
      setRendition(next);
    }
  }, []);

  const onReference = useCallback((f: File) => accept('reference', f), [accept]);
  const onRendition = useCallback((f: File) => accept('rendition', f), [accept]);

  // Auto-submit the moment both slots are filled.
  useEffect(() => {
    if (!reference || !rendition) return;

    const id = requestIdRef.current + 1;
    requestIdRef.current = id;
    let cancelled = false;

    setPending(true);
    setError(null);

    postScoreV2(reference, rendition)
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
  }, [reference, rendition]);

  const askCritic = useCallback(async () => {
    if (!reference || !rendition || !result) return;
    if (judgeInFlightRef.current) return;
    setJudgePending(true);
    setJudgeError(null);
    setJudge(null);
    judgeInFlightRef.current = true;
    try {
      const verdict = await postJudgeV2(reference, rendition, result);
      setJudge(verdict);
    } catch (err: unknown) {
      setJudgeError(errorMessage(err));
    } finally {
      judgeInFlightRef.current = false;
      setJudgePending(false);
    }
  }, [reference, rendition, result]);

  const bothPresent = Boolean(reference && rendition);

  return (
    <div className="flex flex-col gap-12">
      {/* ── The two inputs ─────────────────────────────────────────── */}
      <motion.div
        className="grid grid-cols-1 gap-6 md:grid-cols-2"
        initial={{ opacity: 0, y: 32 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, margin: '-100px' }}
        transition={{ duration: DUR.section, delay: 0.05, ease: EASES.outExpo }}
      >
        <div className="flex flex-col gap-3">
          <Dropzone label="Reference (photo)" onFile={onReference} previewUrl={referenceUrl} />
          <p className="text-xs text-muted">
            <span className="text-accent">A</span> · the ground truth. The critic always sees this
            one first.
          </p>
        </div>
        <div className="flex flex-col gap-3">
          <Dropzone label="Rendition (drawing)" onFile={onRendition} previewUrl={renditionUrl} />
          <p className="text-xs text-muted">
            <span className="text-accent">B</span> · the attempt. Sketch, painting, render — the
            style gap is the point.
          </p>
        </div>
      </motion.div>

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-rose/30 bg-rose/[0.08] px-4 py-3 text-sm text-rose"
        >
          {error}
        </p>
      ) : null}

      {!bothPresent && !error ? (
        <GlassPanel className="p-8">
          <p className="mx-auto max-w-xl text-center text-sm text-muted">
            Drop both images to begin. Alignment happens on Canny edge maps only — never on raw
            pixels, because a photograph and a pencil drawing share almost no gradient statistics
            and any pixel-space alignment would confidently line up the wrong things.
          </p>
        </GlassPanel>
      ) : null}

      {pending ? <CompareSkeleton /> : null}

      {/* ── Results ────────────────────────────────────────────────── */}
      {!pending && result ? (
        <div className="flex flex-col gap-12">
          <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {AXIS_ORDER.map((key, index) => {
              const axis = result.axes[key];
              if (!axis) return null;
              const weight = result.weights?.[key] ?? FALLBACK_WEIGHTS[key];

              return (
                <motion.div
                  key={key}
                  className="flex flex-col items-center gap-3 text-center"
                  initial={{ opacity: 0, y: 20, scale: 0.94 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: DUR.panel, delay: index * 0.08, ease: EASES.outExpo }}
                  title={axis.description}
                >
                  <ScoreRing
                    value={clamp01to100(axis.score)}
                    label={AXIS_LABELS[key]}
                    size={120}
                    color={AXIS_COLOR[key]}
                  />
                  <div className="flex flex-col gap-1">
                    <p
                      className={`text-xs font-medium ${
                        key === 'semantic' ? 'text-mint' : 'text-accent'
                      }`}
                    >
                      ×{weight.toFixed(2)}
                    </p>
                    <p className="text-[0.7rem] uppercase tracking-[0.14em] text-muted">
                      {AXIS_ALGO[key]}
                    </p>
                    <p className="text-[0.7rem] text-muted/70">raw {formatRaw(axis.raw)}</p>
                  </div>
                </motion.div>
              );
            })}
          </div>

          <motion.div
            className="flex flex-col items-center gap-3"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.panel, delay: 0.35, ease: EASES.outExpo }}
          >
            <p className="text-xs uppercase tracking-[0.2em] text-muted">weighted likeness</p>
            <p className="bg-gradient-to-r from-accent to-mint bg-clip-text font-display text-[length:var(--fs-h2)] font-medium leading-none text-transparent">
              {Number.isFinite(result.composite) ? result.composite.toFixed(1) : '—'}
              <span className="text-[length:var(--fs-h3)] text-muted"> / 100</span>
            </p>
          </motion.div>

          {/* Per-axis descriptions — the honest caveats live here. */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {AXIS_ORDER.map((key) => {
              const axis = result.axes[key];
              if (!axis) return null;
              return (
                <div
                  key={key}
                  className="rounded-xl border border-line bg-white/[0.02] px-4 py-3 transition-colors duration-200 hover:border-accent/40"
                >
                  <p className="text-sm text-ink">
                    {AXIS_LABELS[key]}
                    <span className="px-2 text-white/20">·</span>
                    <span className="text-muted">{clamp01to100(axis.score).toFixed(0)}/100</span>
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{axis.description}</p>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col gap-6 border-t border-line pt-8">
            {!judge && !judgePending ? (
              <div className="flex flex-col items-start gap-3">
                <NeonButton onClick={askCritic} disabled={judgePending}>
                  Ask the AI critic
                </NeonButton>
                <p className="max-w-prose text-xs text-muted">
                  Four numbers cannot tell you that the eyes are too far apart. Both images go to
                  the VLM at 640px — A then B, always in that order — and it grades the translation.
                </p>
              </div>
            ) : null}

            {judgePending ? (
              <JudgePendingPanel note="Comparing two images takes 10–15 seconds — both frames plus the similarity table are read before the verdict." />
            ) : null}

            {judgeError && !judgePending ? (
              <JudgeErrorPanel message={judgeError} onRetry={askCritic} />
            ) : null}

            {judge && !judgePending ? (
              <>
                <JudgePanel judge={judge} dimensionLabels={V2_DIMENSION_LABELS} />
                <div>
                  <NeonButton variant="ghost" onClick={askCritic} disabled={judgePending}>
                    Ask again
                  </NeonButton>
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
