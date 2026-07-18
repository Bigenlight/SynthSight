import type { ReactNode } from 'react';

export interface GlassPanelProps {
  children: ReactNode;
  className?: string;
  /** Adds the accent violet halo. Use sparingly — it marks the focal panel. */
  glow?: boolean;
}

/**
 * The site's primary surface: a frosted pane over the void.
 *
 * VRAM discipline: `backdrop-filter` is a real GPU cost and the build spec caps
 * the page at two blurred layers visible at once. Never nest GlassPanels.
 */
export function GlassPanel({ children, className = '', glow = false }: GlassPanelProps) {
  return (
    <div
      className={`glass relative ${className}`}
      style={glow ? { boxShadow: '0 0 40px rgba(124, 92, 255, 0.15)' } : undefined}
    >
      {children}
    </div>
  );
}

export default GlassPanel;
