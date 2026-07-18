import { useEffect, useState } from 'react';
import { CSS_EASES } from '../../lib/motion';

export interface ScoreRingProps {
  /** 0-100. Values outside the range are clamped. */
  value: number;
  label: string;
  /** Outer diameter in px. */
  size?: number;
  /** Any CSS color for the progress arc. */
  color?: string;
}

/**
 * A composite score, drawn as an SVG arc.
 *
 * Pure SVG — no canvas, no WebGL. The arc sweeps from empty to `value` on mount
 * via a CSS transition on stroke-dashoffset, so it costs nothing per frame.
 */
export function ScoreRing({ value, label, size = 120, color = '#7c5cff' }: ScoreRingProps) {
  const clamped = Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;

  const stroke = Math.max(4, Math.round(size / 12));
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;

  // Start empty, then sweep to the value one frame later so the browser has a
  // previous value to transition FROM. Also re-sweeps whenever `value` changes.
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setProgress(clamped));
    return () => cancelAnimationFrame(raf);
  }, [clamped]);

  const offset = circumference * (1 - progress / 100);

  return (
    <div className="inline-flex flex-col items-center gap-3">
      <div className="relative" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`${label}: ${Math.round(clamped)} out of 100`}
          style={{ transform: 'rotate(-90deg)' }}
        >
          {/* Track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255, 255, 255, 0.08)"
            strokeWidth={stroke}
          />
          {/* Progress arc */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{ transition: `stroke-dashoffset 600ms ${CSS_EASES.outExpo}` }}
          />
        </svg>

        <div className="absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <span className="font-display text-ink text-2xl font-medium tabular-nums leading-none">
            {Math.round(clamped)}
          </span>
        </div>
      </div>

      <span className="text-muted text-sm text-center leading-tight">{label}</span>
    </div>
  );
}

export default ScoreRing;
