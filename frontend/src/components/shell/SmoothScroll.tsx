import { useEffect, type ReactNode } from 'react';
import Lenis from 'lenis';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

/**
 * Module-level handle to the single Lenis instance. Kept outside React so that
 * non-render code (nav links, footer links, hero scroll cue) can drive the page
 * without threading a context through every component.
 */
let lenisInstance: Lenis | null = null;

/** The live Lenis instance, or null before <SmoothScroll> has mounted. */
export function getLenis(): Lenis | null {
  return lenisInstance;
}

/**
 * Smooth-scrolls the viewport to the section with the given id.
 * Falls back to native smooth scrolling if Lenis is not mounted yet.
 */
export function scrollToSection(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const lenis = lenisInstance;
  if (lenis) {
    lenis.scrollTo(el, { duration: 1.2 });
  } else {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

export interface SmoothScrollProps {
  children: ReactNode;
}

/**
 * Owns page scrolling. Lenis wraps the native window scroll (no wrapper element
 * is required), and GSAP's ticker — not a second rAF loop — drives it, so
 * ScrollTrigger and Lenis stay on the exact same frame.
 */
export function SmoothScroll({ children }: SmoothScrollProps) {
  useEffect(() => {
    const lenis = new Lenis({ lerp: 0.1, autoRaf: false });
    lenisInstance = lenis;

    const onScroll = () => ScrollTrigger.update();
    lenis.on('scroll', onScroll);

    const tick = (time: number) => {
      // GSAP's ticker reports seconds; Lenis wants milliseconds.
      lenis.raf(time * 1000);
    };
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);

    return () => {
      gsap.ticker.remove(tick);
      gsap.ticker.lagSmoothing(500, 33);
      lenis.off('scroll', onScroll);
      lenis.destroy();
      if (lenisInstance === lenis) lenisInstance = null;
    };
  }, []);

  return <>{children}</>;
}

export default SmoothScroll;
