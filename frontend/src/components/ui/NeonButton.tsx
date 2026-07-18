import type { ReactNode } from 'react';
import { CSS_EASES, DUR } from '../../lib/motion';

export interface NeonButtonProps {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'ghost';
  disabled?: boolean;
  type?: 'button' | 'submit';
}

const TRANSITION = `all ${DUR.micro}s ${CSS_EASES.outExpo}`;

/**
 * The site's only button. `primary` is the electric-violet CTA and is reserved
 * for the one real action in a section; everything else is `ghost`.
 */
export function NeonButton({
  children,
  onClick,
  variant = 'primary',
  disabled = false,
  type = 'button',
}: NeonButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-xl px-6 py-3 font-medium select-none ' +
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

  const look =
    variant === 'primary'
      ? 'bg-accent text-white hover:brightness-110 active:brightness-95'
      : 'bg-transparent text-ink border border-line hover:border-accent hover:bg-white/5';

  const state = disabled ? 'opacity-40 pointer-events-none' : 'cursor-pointer';

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      className={`${base} ${look} ${state}`}
      style={{
        transition: TRANSITION,
        boxShadow: variant === 'primary' && !disabled ? '0 0 24px rgba(124, 92, 255, 0.4)' : undefined,
      }}
    >
      {children}
    </button>
  );
}

export default NeonButton;
