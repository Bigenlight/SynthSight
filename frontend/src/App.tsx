import { useEffect } from 'react';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';

import { Footer, Hero, Nav, SmoothScroll } from './components/shell';
import { PoseSection } from './features/pose';
import { ChatSection } from './features/chat';
import { ScoreV1Section, ScoreV2Section } from './features/score';

// All GSAP plugins have been free since April 2025 — no license key, no
// club-plugin registry. Registered exactly once, here, for the whole app.
gsap.registerPlugin(ScrollTrigger, SplitText);

export default function App() {
  // Sections mount with async content (webcam stage, dropzones, fonts), so the
  // trigger positions computed on first paint are stale. Refresh once the page
  // has actually settled.
  useEffect(() => {
    const refresh = () => ScrollTrigger.refresh();
    const id = window.setTimeout(refresh, 0);
    window.addEventListener('load', refresh);
    if (document.fonts) void document.fonts.ready.then(refresh);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('load', refresh);
    };
  }, []);

  return (
    <SmoothScroll>
      <Nav />
      <main>
        <Hero />
        <PoseSection />
        <ChatSection />
        <ScoreV1Section />
        <ScoreV2Section />
      </main>
      <Footer />
      <div className="grain" aria-hidden="true" />
    </SmoothScroll>
  );
}
