import { motion } from 'motion/react';
import { MetricBar } from '../../components/ui';
import { DUR, EASES } from '../../lib/motion';
import type { MetricResult } from '../../lib/api';

/**
 * Shared shimmer keyframes. React 19 hoists <style href precedence> into <head>
 * and de-duplicates by href, so rendering this from several places is safe.
 */
function ShimmerStyle() {
  return (
    <style href="synth-shimmer" precedence="default">
      {`@keyframes synth-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}`}
    </style>
  );
}

/** A single animated-gradient placeholder block. */
export function Shimmer({
  className = '',
  radius = '0.5rem',
}: {
  className?: string;
  radius?: string;
}) {
  return (
    <>
      <ShimmerStyle />
      <div
        aria-hidden="true"
        className={className}
        style={{
          borderRadius: radius,
          backgroundImage:
            'linear-gradient(90deg, rgba(255,255,255,0.03) 0%, rgba(255,255,255,0.10) 50%, rgba(255,255,255,0.03) 100%)',
          backgroundSize: '200% 100%',
          animation: 'synth-shimmer 1.4s ease-in-out infinite',
        }}
      />
    </>
  );
}

/** Loading state for the v1 results column: a ring ghost plus twelve bar ghosts. */
export function ScoreBreakdownSkeleton() {
  return (
    <div className="flex flex-col gap-10" role="status" aria-label="Computing metrics">
      <div className="flex items-center gap-6">
        <Shimmer className="h-[180px] w-[180px] shrink-0" radius="9999px" />
        <div className="flex w-full flex-col gap-3">
          <Shimmer className="h-4 w-2/3" />
          <Shimmer className="h-3 w-1/2" />
          <Shimmer className="h-3 w-1/3" />
        </div>
      </div>
      <div className="flex flex-col gap-8">
        {GROUPS.map((group) => (
          <div key={group.title} className="flex flex-col gap-4">
            <Shimmer className="h-3 w-32" />
            {group.keys.map((key) => (
              <div key={key} className="flex flex-col gap-2">
                <Shimmer className="h-3 w-2/5" />
                <Shimmer className="h-1.5 w-full" radius="9999px" />
              </div>
            ))}
          </div>
        ))}
      </div>
      <span className="sr-only">Computing twelve deterministic metrics on the CPU…</span>
    </div>
  );
}

type MetricGroup = {
  title: string;
  eyebrow: string;
  keys: readonly string[];
};

const GROUPS: readonly MetricGroup[] = [
  {
    title: 'Composition',
    eyebrow: 'spectral-residual saliency · felzenszwalb · box-counting',
    keys: [
      'rule_of_thirds',
      'golden_ratio',
      'balance',
      'symmetry',
      'simplicity',
      'fractal_dimension',
    ],
  },
  {
    title: 'Color & Detail',
    eyebrow: 'matsuda templates · hasler–süsstrunk · rank entropy',
    keys: [
      'color_harmony',
      'colorfulness',
      'palette_entropy',
      'sharpness',
      'edge_density',
      'local_detail',
    ],
  },
];

const LABELS: Record<string, string> = {
  rule_of_thirds: 'Rule of thirds',
  golden_ratio: 'Golden ratio (φ grid)',
  balance: 'Balance',
  symmetry: 'Symmetry',
  simplicity: 'Simplicity / figure–ground',
  fractal_dimension: 'Fractal dimension',
  color_harmony: 'Color harmony (Matsuda)',
  colorfulness: 'Colorfulness (Hasler–Süsstrunk)',
  palette_entropy: 'Palette entropy',
  sharpness: 'Sharpness',
  edge_density: 'Edge density',
  local_detail: 'Local detail',
};

/** Compact, sig-fig-aware number formatting for the raw instrument reading. */
function formatRaw(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  if (magnitude === 0) return '0';
  if (magnitude >= 1000) return value.toExponential(2);
  if (magnitude >= 100) return value.toFixed(0);
  if (magnitude >= 1) return value.toFixed(2);
  if (magnitude >= 0.001) return value.toFixed(3);
  return value.toExponential(1);
}

function rawLine(metric: MetricResult, weight: number | undefined): string {
  const raw = `raw ${formatRaw(metric.raw)}`;
  if (typeof weight !== 'number' || !Number.isFinite(weight)) return raw;
  return `${raw} · weight ×${weight.toFixed(2)}`;
}

export type ScoreBreakdownProps = {
  metrics: Record<string, MetricResult>;
  weights: Record<string, number>;
};

/**
 * The twelve-metric readout: fixed display order, grouped, each bar carrying the
 * backend's own description of the algorithm that produced it.
 */
export function ScoreBreakdown({ metrics, weights }: ScoreBreakdownProps) {
  // Anything the backend returns that we do not have an explicit slot for still
  // gets shown, rather than silently disappearing.
  const known = new Set(GROUPS.flatMap((group) => group.keys));
  const extras = Object.keys(metrics).filter((key) => !known.has(key));
  const groups: MetricGroup[] = [...GROUPS];
  if (extras.length > 0) {
    groups.push({ title: 'Other', eyebrow: 'additional readings', keys: extras });
  }

  let barIndex = 0;

  return (
    <div className="flex flex-col gap-10">
      {groups.map((group) => {
        const rows = group.keys.filter((key) => Boolean(metrics[key]));
        if (rows.length === 0) return null;

        return (
          <section key={group.title} className="flex flex-col gap-5">
            <header className="flex flex-col gap-1 border-b border-line pb-3">
              <h4 className="font-display text-lg font-medium text-ink">{group.title}</h4>
              <p className="text-xs uppercase tracking-[0.18em] text-muted">{group.eyebrow}</p>
            </header>

            <div className="flex flex-col gap-5">
              {rows.map((key) => {
                const metric = metrics[key];
                const delay = barIndex * 0.04;
                barIndex += 1;

                return (
                  <motion.div
                    key={key}
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: DUR.panel, delay, ease: EASES.outExpo }}
                  >
                    <MetricBar
                      label={LABELS[key] ?? key}
                      score={metric.score}
                      raw={rawLine(metric, weights?.[key])}
                      description={metric.description}
                      notApplicable={!metric.applicable}
                    />
                  </motion.div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
