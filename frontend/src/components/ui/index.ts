/**
 * SYNTH·SIGHT — shared UI kit.
 *
 * The whole app imports from here: `import { GlassPanel, NeonButton } from '../../components/ui'`.
 * This layer depends on nothing but React, lib/motion, and the stylesheets —
 * never on features/ or App.
 */

export { GlassPanel } from './GlassPanel';
export type { GlassPanelProps } from './GlassPanel';

export { SectionHeading } from './SectionHeading';
export type { SectionHeadingProps } from './SectionHeading';

export { NeonButton } from './NeonButton';
export type { NeonButtonProps } from './NeonButton';

export { ScoreRing } from './ScoreRing';
export type { ScoreRingProps } from './ScoreRing';

export { MetricBar } from './MetricBar';
export type { MetricBarProps } from './MetricBar';

export { Dropzone } from './Dropzone';
export type { DropzoneProps } from './Dropzone';
