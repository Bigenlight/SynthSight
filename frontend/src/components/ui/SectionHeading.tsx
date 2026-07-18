export interface SectionHeadingProps {
  /** Short all-caps kicker, e.g. 'REALTIME · IN-BROWSER · 33 KEYPOINTS'. */
  eyebrow: string;
  title: string;
  description?: string;
}

/**
 * The standard section header: accent eyebrow, display title at --fs-h2,
 * optional muted deck capped at a readable measure.
 */
export function SectionHeading({ eyebrow, title, description }: SectionHeadingProps) {
  return (
    <header className="flex flex-col gap-4">
      <p className="text-accent text-sm font-medium uppercase tracking-[0.2em]">{eyebrow}</p>

      <h2
        className="font-display text-ink font-medium leading-[1.05] tracking-[-0.02em]"
        style={{ fontSize: 'var(--fs-h2)' }}
      >
        {title}
      </h2>

      {description ? (
        <p className="text-muted max-w-prose" style={{ fontSize: 'var(--fs-body)' }}>
          {description}
        </p>
      ) : null}
    </header>
  );
}

export default SectionHeading;
