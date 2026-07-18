/**
 * SYNTH·SIGHT — motion vocabulary.
 *
 * The single source of truth for easing curves and durations across the site.
 * Every animation in every workstream pulls from here: no ad-hoc bezier values,
 * no ad-hoc durations. Mirrors the CSS custom properties in styles/theme.css
 * (--ease-out-expo, --ease-in-out-quart, --dur-*); keep the two in sync.
 *
 * Division of labour (locked by the build spec):
 *   - Lenis owns scrolling.
 *   - GSAP ScrollTrigger owns pinning and scrub.
 *   - `motion` (motion/react) owns component enter/exit.
 */

/**
 * Cubic-bezier control points, in the tuple form `motion` expects for
 * `transition.ease`.
 *
 *   outExpo     — entrances. Fast out of the gate, long soft landing.
 *   inOutQuart  — scroll-scrubbed and reversible motion. Symmetric.
 */
export const EASES = {
  outExpo: [0.16, 1, 0.3, 1] as const,
  inOutQuart: [0.76, 0, 0.24, 1] as const,
} as const;

/**
 * GSAP string eases. GSAP's own named curves are near-equivalents of the
 * bezier pair above and are cheaper for GSAP to evaluate than a raw
 * CustomEase, so use these for anything GSAP drives.
 *
 *   enter — one-shot entrance tweens (≈ outExpo)
 *   scrub — ScrollTrigger scrub / pin tweens (≈ inOutQuart)
 */
export const GSAP_EASES = {
  enter: 'power3.out',
  scrub: 'power2.inOut',
} as const;

/**
 * Duration scale, in SECONDS (the unit both `motion` and GSAP take).
 *
 *   micro   — hovers, button presses, toggles, tooltips
 *   panel   — a card, panel, or message entering
 *   section — a whole section revealing on scroll
 *   hero    — the headline, once, on first paint
 */
export const DUR = {
  micro: 0.2,
  panel: 0.6,
  section: 0.9,
  hero: 1.6,
} as const;

/** CSS `transition-timing-function` strings, for hand-written CSS/inline styles. */
export const CSS_EASES = {
  outExpo: 'cubic-bezier(0.16, 1, 0.3, 1)',
  inOutQuart: 'cubic-bezier(0.76, 0, 0.24, 1)',
} as const;

export type EaseName = keyof typeof EASES;
export type DurationName = keyof typeof DUR;

/**
 * Ready-made `motion` variants for the site's standard fade-up entrance.
 * Usage: <motion.div variants={fadeUp()} initial="hidden" whileInView="visible"
 *          viewport={{ once: true, margin: '-10%' }} />
 */
export const fadeUp = (distance = 24, duration: number = DUR.panel, delay = 0) =>
  ({
    hidden: { opacity: 0, y: distance },
    visible: {
      opacity: 1,
      y: 0,
      transition: { duration, delay, ease: EASES.outExpo },
    },
  }) as const;

/**
 * Parent variant that staggers its children's entrances.
 * Pair with `fadeUp()` on each child.
 */
export const staggerChildren = (stagger = 0.08, delayChildren = 0) =>
  ({
    hidden: {},
    visible: {
      transition: { staggerChildren: stagger, delayChildren },
    },
  }) as const;

/** The site's default transition object for one-off `motion` animate props. */
export const TRANSITION = {
  duration: DUR.panel,
  ease: EASES.outExpo,
} as const;
