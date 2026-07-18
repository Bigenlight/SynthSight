import { useRef } from 'react';
import { motion } from 'motion/react';
import gsap from 'gsap';
import { useGSAP } from '@gsap/react';
import { SplitText } from 'gsap/SplitText';
import { HeroBackground } from './HeroBackground';
import { scrollToSection } from './SmoothScroll';
import { DUR, EASES, GSAP_EASES } from '../../lib/motion';

const outExpo = EASES.outExpo as unknown as [number, number, number, number];

export function Hero() {
  const sectionRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const cueRef = useRef<HTMLButtonElement>(null);

  useGSAP(
    () => {
      const headline = headlineRef.current;
      const content = contentRef.current;
      const section = sectionRef.current;
      const cue = cueRef.current;
      if (!headline || !content || !section || !cue) return;

      let split: SplitText | null = null;
      let reveal: gsap.core.Tween | null = null;
      let cancelled = false;

      // Split only once the variable font has actually loaded, otherwise the
      // per-character metrics are measured against the fallback face and the
      // reveal lands on the wrong glyph boxes.
      const runReveal = () => {
        if (cancelled || !headlineRef.current) return;
        split = new SplitText(headline, { type: 'chars', mask: 'chars' });
        gsap.set(headline, { autoAlpha: 1 });
        reveal = gsap.from(split.chars, {
          yPercent: 110,
          opacity: 0,
          stagger: 0.03,
          duration: 1.2,
          ease: GSAP_EASES.enter,
          delay: 0.2,
        });
      };

      if (document.fonts && document.fonts.status !== 'loaded') {
        document.fonts.ready.then(runReveal);
      } else {
        runReveal();
      }

      // Parallax the whole hero out as the section leaves.
      gsap.to(content, {
        yPercent: -20,
        opacity: 0,
        ease: GSAP_EASES.scrub,
        scrollTrigger: {
          trigger: section,
          start: 'top top',
          end: 'bottom top',
          scrub: true,
        },
      });

      // The cue disappears well before the content does.
      gsap.to(cue, {
        opacity: 0,
        y: 24,
        ease: GSAP_EASES.scrub,
        scrollTrigger: {
          trigger: section,
          start: 'top top',
          end: '25% top',
          scrub: true,
        },
      });

      return () => {
        cancelled = true;
        reveal?.kill();
        split?.revert();
      };
    },
    { scope: sectionRef },
  );

  return (
    <section
      id="hero"
      ref={sectionRef}
      className="relative flex min-h-screen w-full items-center justify-center overflow-hidden"
    >
      <HeroBackground />

      <div
        ref={contentRef}
        className="relative z-10 mx-auto flex w-full max-w-[1200px] flex-col items-center px-6 text-center"
      >
        <motion.p
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.panel, ease: outExpo, delay: 0.1 }}
          className="mb-6 text-[0.7rem] font-medium uppercase tracking-[0.28em] text-accent sm:text-sm"
        >
          Running 100% locally on one RTX 3080
        </motion.p>

        <h1
          ref={headlineRef}
          style={{ fontSize: 'var(--fs-hero)', visibility: 'hidden' }}
          className="font-display font-medium leading-[0.92] tracking-tight text-ink"
        >
          SYNTH·SIGHT
        </h1>

        <motion.div
          initial={{ opacity: 0, scaleX: 0 }}
          animate={{ opacity: 1, scaleX: 1 }}
          transition={{ duration: DUR.section, ease: outExpo, delay: 0.9 }}
          className="mt-8 h-px w-full max-w-md origin-center bg-gradient-to-r from-transparent via-accent to-mint"
        />

        <motion.p
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: DUR.section, ease: outExpo, delay: 1.05 }}
          className="mt-8 max-w-2xl text-balance text-muted"
          style={{ fontSize: 'var(--fs-body)' }}
        >
          A vision-language playground — pose tracking, art scoring, and a VLM that sees you.
        </motion.p>
      </div>

      <button
        ref={cueRef}
        type="button"
        onClick={() => scrollToSection('pose')}
        aria-label="Scroll to the pose tracking section"
        className="absolute bottom-10 left-1/2 z-10 flex -translate-x-1/2 flex-col items-center gap-3 rounded-full px-4 py-2 text-muted transition-colors duration-200 hover:text-ink focus-visible:outline-none"
      >
        <span className="text-[0.65rem] uppercase tracking-[0.24em]">Scroll</span>
        <motion.span
          aria-hidden="true"
          className="block h-10 w-px origin-top bg-gradient-to-b from-accent to-transparent"
          initial={{ scaleY: 0 }}
          animate={{ scaleY: [0, 1, 1], opacity: [1, 1, 0] }}
          transition={{ duration: 1.8, ease: 'easeInOut', repeat: Infinity, repeatDelay: 0.2 }}
        />
      </button>
    </section>
  );
}

export default Hero;
