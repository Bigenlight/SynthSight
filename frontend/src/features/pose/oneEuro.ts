/**
 * Vendored One-Euro filter (Casiez, Roussel & Vogel, CHI 2012).
 *
 * "1e Filter: A Simple Speed-based Low-pass Filter for Noisy Input in
 * Interactive Systems" — an adaptive exponential smoother whose cutoff
 * frequency rises with the signal's speed, so it kills jitter when the
 * signal is still and stops lagging when the signal moves fast.
 *
 * Tuned defaults for MediaPipe pose landmarks at ~30fps (locked by spec):
 *   freq = 30, mincutoff = 0.7, beta = 0.4, dcutoff = 1.0
 */

/** Simple exponential low-pass: s_t = a*x_t + (1-a)*s_{t-1}. */
export class LowPassFilter {
  private s = 0;
  private y = 0;
  private initialized = false;

  filter(value: number, alpha: number): number {
    if (!this.initialized) {
      this.s = value;
      this.initialized = true;
    } else {
      this.s = alpha * value + (1 - alpha) * this.s;
    }
    this.y = value;
    return this.s;
  }

  hasLastRawValue(): boolean {
    return this.initialized;
  }

  lastRawValue(): number {
    return this.y;
  }

  reset(): void {
    this.s = 0;
    this.y = 0;
    this.initialized = false;
  }
}

export interface OneEuroOptions {
  /** Nominal sampling rate in Hz. Re-estimated from timestamps at runtime. */
  freq?: number;
  /** Minimum cutoff frequency (Hz). Lower = smoother when still. */
  mincutoff?: number;
  /** Speed coefficient. Higher = less lag when moving fast. */
  beta?: number;
  /** Cutoff for the derivative low-pass (Hz). */
  dcutoff?: number;
}

export class OneEuroFilter {
  freq: number;
  mincutoff: number;
  beta: number;
  dcutoff: number;

  private readonly xFilter = new LowPassFilter();
  private readonly dxFilter = new LowPassFilter();
  private lastTimeMs: number | null = null;

  constructor(opts: OneEuroOptions = {}) {
    this.freq = opts.freq ?? 30;
    this.mincutoff = opts.mincutoff ?? 0.7;
    this.beta = opts.beta ?? 0.4;
    this.dcutoff = opts.dcutoff ?? 1.0;
  }

  /** Smoothing factor for a given cutoff frequency at the current rate. */
  private alpha(cutoff: number): number {
    const te = 1 / this.freq;
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / te);
  }

  /**
   * @param value       raw sample
   * @param timestampMs monotonic timestamp (performance.now()); when supplied,
   *                    the working frequency is re-derived from the delta.
   */
  filter(value: number, timestampMs?: number): number {
    if (!Number.isFinite(value)) return this.xFilter.hasLastRawValue() ? this.xFilter.lastRawValue() : 0;

    if (timestampMs !== undefined) {
      if (this.lastTimeMs !== null && timestampMs > this.lastTimeMs) {
        const dt = (timestampMs - this.lastTimeMs) / 1000;
        if (dt > 0) {
          // Clamp: a stalled tab or a duplicated frame must not blow the filter up.
          this.freq = Math.min(240, Math.max(1, 1 / dt));
        }
      }
      this.lastTimeMs = timestampMs;
    }

    const prev = this.xFilter.hasLastRawValue() ? this.xFilter.lastRawValue() : value;
    const dvalue = (value - prev) * this.freq;
    const edvalue = this.dxFilter.filter(dvalue, this.alpha(this.dcutoff));
    const cutoff = this.mincutoff + this.beta * Math.abs(edvalue);
    return this.xFilter.filter(value, this.alpha(cutoff));
  }

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTimeMs = null;
  }
}

/** Spec-locked factory: freq 30, mincutoff 0.7, beta 0.4, dcutoff 1.0. */
export function createPoseFilter(): OneEuroFilter {
  return new OneEuroFilter({ freq: 30, mincutoff: 0.7, beta: 0.4, dcutoff: 1.0 });
}

/**
 * A bank of One-Euro filters — one per scalar channel.
 * The pose tracker allocates 99 of them (33 landmarks x/y/z).
 */
export class OneEuroBank {
  private readonly filters: OneEuroFilter[];

  constructor(channels: number) {
    this.filters = Array.from({ length: channels }, () => createPoseFilter());
  }

  filter(channel: number, value: number, timestampMs: number): number {
    const f = this.filters[channel];
    if (!f) return value;
    return f.filter(value, timestampMs);
  }

  reset(): void {
    for (const f of this.filters) f.reset();
  }
}
