import { useEffect, useState } from 'react';
import { CSS_EASES } from '../../lib/motion';

export interface MetricBarProps {
  label: string;
  /** 0-100. Ignored (rendered as N/A) when `notApplicable` is set. */
  score: number;
  /** Raw underlying measurement, pre-formatted, e.g. '1.72 (box-count dim)'. */
  raw?: string;
  description?: string;
  /** The metric could not be computed for this image — render an inert bar. */
  notApplicable?: boolean;
}

/**
 * One row of the scoring readout: label, value, and a gradient fill.
 *
 * The fill animates from 0 on mount with a CSS width transition, so a whole
 * 12-metric panel sweeps in for free.
 */
export function MetricBar({ label, score, raw, description, notApplicable = false }: MetricBarProps) {
  const clamped = Number.isFinite(score) ? Math.min(100, Math.max(0, score)) : 0;
  const target = notApplicable ? 100 : clamped;

  const [width, setWidth] = useState(0);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setWidth(target));
    return () => cancelAnimationFrame(raf);
  }, [target]);

  const meta = [raw, description].filter(Boolean).join(' · ');

  return (
    <div className="flex flex-col gap-1.5 w-full">
      <div className="flex items-baseline justify-between gap-4">
        <span className="text-ink text-sm font-medium">{label}</span>
        <span
          className={`text-sm tabular-nums ${notApplicable ? 'text-muted' : 'text-ink font-medium'}`}
        >
          {notApplicable ? 'N/A' : Math.round(clamped)}
        </span>
      </div>

      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-white/5"
        role="meter"
        aria-label={label}
        aria-valuenow={notApplicable ? undefined : Math.round(clamped)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={notApplicable ? 'not applicable' : undefined}
      >
        <div
          className={`h-full rounded-full ${notApplicable ? 'bg-white/10' : ''}`}
          style={{
            width: `${width}%`,
            background: notApplicable ? undefined : 'linear-gradient(90deg, #7c5cff 0%, #3ddc97 100%)',
            transition: `width 600ms ${CSS_EASES.outExpo}`,
          }}
        />
      </div>

      {meta ? <p className="text-muted text-xs leading-snug">{meta}</p> : null}
    </div>
  );
}

export default MetricBar;
