import { motion } from 'motion/react';
import { GlassPanel, NeonButton, ScoreRing } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import type { JudgeV1Response, JudgeV2Response } from '../../lib/api';
import { Shimmer } from './ScoreBreakdown';

export type JudgePanelProps = {
  judge: JudgeV1Response | JudgeV2Response;
  /** Ordered map of score key → human label. Iteration order drives the display order. */
  dimensionLabels: Record<string, string>;
};

function clampScore(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.min(5, Math.max(0, n));
}

/** Five dots, filled up to `score`. Purely decorative — the value is announced in text. */
function DotScale({ score, tone = 'accent' }: { score: number; tone?: 'accent' | 'mint' }) {
  const filled = clampScore(score);
  const fillClass =
    tone === 'mint'
      ? 'bg-mint shadow-[0_0_10px_rgba(61,220,151,0.55)]'
      : 'bg-accent shadow-[0_0_10px_rgba(124,92,255,0.55)]';

  return (
    <div className="flex items-center gap-1.5" aria-hidden="true">
      {[0, 1, 2, 3, 4].map((i) => (
        <span
          key={i}
          className={`h-2.5 w-2.5 rounded-full transition-colors duration-200 ${
            i < filled ? fillClass : 'bg-white/10'
          }`}
        />
      ))}
    </div>
  );
}

function formatComposite(value: number): string {
  return Number.isFinite(value) ? value.toFixed(1) : '—';
}

/**
 * The AI critic's verdict: a blended score ring, the five rubric dimensions as dot
 * scales, the holistic critique, and — the good part — its argument with the
 * instruments, collapsed but one click away.
 */
export function JudgePanel({ judge, dimensionLabels }: JudgePanelProps) {
  const scores = judge.scores as unknown as Record<string, number>;
  const dimensions = Object.entries(dimensionLabels);
  const confidence = clampScore(judge.confidence);

  return (
    <motion.div
      initial={{ opacity: 0, y: 24 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: DUR.panel, ease: EASES.outExpo }}
    >
      <GlassPanel glow className="p-6 sm:p-8">
        <div className="flex flex-col gap-8">
          <header className="flex flex-col gap-1">
            <p className="text-xs uppercase tracking-[0.2em] text-accent">
              Qwen3-VL-8B · the AI critic
            </p>
            <h4 className="font-display text-2xl font-medium text-ink">
              It looked, then it argued
            </h4>
          </header>

          <div className="flex flex-col items-start gap-8 sm:flex-row sm:items-center">
            <div className="shrink-0">
              <ScoreRing
                value={Math.min(100, Math.max(0, judge.blended_composite))}
                label="blended verdict"
                size={140}
                color="#3ddc97"
              />
            </div>

            <div className="flex flex-col gap-3 text-sm">
              <p className="text-muted">
                <span className="font-display text-ink">{formatComposite(judge.llm_composite)}</span>
                <span className="text-muted"> / 100 from the critic</span>
                <span className="px-2 text-white/20">·</span>
                <span className="text-muted">blended 50/50 with the instruments →</span>{' '}
                <span className="font-display text-mint">
                  {formatComposite(judge.blended_composite)}
                </span>
              </p>
              <div className="flex items-center gap-3">
                <span className="text-xs uppercase tracking-[0.18em] text-muted">confidence</span>
                <DotScale score={confidence} tone="mint" />
                <span className="text-xs text-muted">{confidence}/5</span>
              </div>
              <p className="max-w-prose text-xs text-muted">
                The model never emits the displayed number — it scores five rubric dimensions 0–5
                and the backend does the arithmetic.
              </p>
            </div>
          </div>

          <ul className="flex flex-col gap-3">
            {dimensions.map(([key, label]) => {
              const value = clampScore(scores?.[key]);
              return (
                <li
                  key={key}
                  className="flex items-center justify-between gap-4 border-b border-line pb-3 last:border-b-0 last:pb-0"
                >
                  <span className="text-sm text-ink">{label}</span>
                  <span className="flex items-center gap-3">
                    <DotScale score={value} />
                    <span className="w-8 text-right text-sm text-muted">{value}/5</span>
                  </span>
                </li>
              );
            })}
          </ul>

          {judge.critique ? (
            <blockquote className="border-l-2 border-accent pl-4 font-sans text-base italic leading-relaxed text-ink/90">
              {judge.critique}
            </blockquote>
          ) : null}

          {judge.metric_commentary ? (
            <details className="group rounded-xl border border-line bg-white/[0.02] p-4 open:bg-white/[0.03]">
              <summary className="cursor-pointer list-none text-sm font-medium text-ink outline-none transition-colors duration-200 hover:text-accent focus-visible:text-accent">
                <span className="mr-2 inline-block text-accent transition-transform duration-200 group-open:rotate-90">
                  ▸
                </span>
                How it argued with the instruments
              </summary>
              <p className="mt-4 max-w-prose whitespace-pre-line text-sm leading-relaxed text-muted">
                {judge.metric_commentary}
              </p>
            </details>
          ) : null}
        </div>
      </GlassPanel>
    </motion.div>
  );
}

/** Shown while the VLM is prefilling + decoding. */
export function JudgePendingPanel({ note }: { note: string }) {
  return (
    <GlassPanel className="p-6 sm:p-8">
      <div className="flex flex-col gap-6" role="status">
        <div className="flex items-center gap-4">
          <span className="relative flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-60" />
            <span className="relative inline-flex h-3 w-3 rounded-full bg-accent" />
          </span>
          <p className="text-sm text-ink">The critic is looking…</p>
        </div>
        <div className="flex flex-col gap-3">
          <Shimmer className="h-3 w-5/6" />
          <Shimmer className="h-3 w-4/6" />
          <Shimmer className="h-3 w-3/6" />
        </div>
        <p className="text-xs text-muted">{note}</p>
      </div>
    </GlassPanel>
  );
}

/**
 * The rare-but-real failure surface: the backend already retried the JSON parse
 * once internally, so anything reaching here is a genuine 502/503.
 */
export function JudgeErrorPanel({
  message,
  onRetry,
}: {
  message?: string | null;
  onRetry: () => void;
}) {
  const warming = Boolean(message && /unavailable|unreachable|503/i.test(message));
  const headline = warming
    ? 'The local VLM is still warming up'
    : 'The critic choked on its own JSON — retry';
  const detail = warming
    ? 'The model container needs ~1–3 minutes after first start before it can see.'
    : 'The backend already asked it once more, politely. Sometimes an 8B model just refuses to close a brace.';

  return (
    <div className="rounded-2xl bg-rose/[0.06] p-px ring-1 ring-rose/30">
      <GlassPanel className="p-6">
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-xs uppercase tracking-[0.2em] text-rose">judge error</p>
            <h4 className="font-display text-xl font-medium text-ink">{headline}</h4>
          </div>
          <p className="max-w-prose text-sm text-muted">{detail}</p>
          {message ? (
            <p className="max-w-prose break-words rounded-lg border border-line bg-white/[0.03] px-3 py-2 text-xs tracking-tight text-muted/80">
              {message}
            </p>
          ) : null}
          <div>
            <NeonButton variant="ghost" onClick={onRetry}>
              Try again
            </NeonButton>
          </div>
        </div>
      </GlassPanel>
    </div>
  );
}
