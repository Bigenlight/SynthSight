import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { getHealth } from '../../lib/api';
import { scrollToSection } from './SmoothScroll';
import { DUR, EASES } from '../../lib/motion';

const outExpo = EASES.outExpo as unknown as [number, number, number, number];

const LINKS = [
  { id: 'pose', label: 'Pose' },
  { id: 'chat', label: 'Chat' },
  { id: 'score', label: 'Score' },
  { id: 'compare', label: 'Compare' },
] as const;

type LlmStatus = 'ready' | 'loading' | 'unreachable' | 'unknown';

const STATUS_TEXT: Record<LlmStatus, string> = {
  ready: 'local VLM: ready',
  loading: 'local VLM: warming up',
  unreachable: 'local VLM: offline',
  unknown: 'local VLM: checking…',
};

const STATUS_LABEL: Record<LlmStatus, string> = {
  ready: 'ready',
  loading: 'warming up',
  unreachable: 'offline',
  unknown: 'checking',
};

function StatusDot({ status }: { status: LlmStatus }) {
  const color =
    status === 'ready'
      ? 'bg-mint'
      : status === 'loading'
        ? 'bg-accent'
        : status === 'unreachable'
          ? 'bg-rose'
          : 'bg-muted';

  return (
    <span
      className="relative flex h-2 w-2 shrink-0 items-center justify-center"
      role="status"
      aria-label={STATUS_TEXT[status]}
    >
      {status === 'loading' && (
        <span className={`absolute inline-flex h-2 w-2 animate-ping rounded-full ${color} opacity-75`} />
      )}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${color}`} />
    </span>
  );
}

export function Nav() {
  const [status, setStatus] = useState<LlmStatus>('unknown');
  const [active, setActive] = useState<string>('hero');

  // Poll the backend for VLM readiness. The model container takes 1-3 minutes
  // to become healthy on a cold start, so this dot is genuinely load-bearing.
  useEffect(() => {
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await getHealth();
        if (cancelled) return;
        const llm = (res as { llm?: string } | null)?.llm;
        if (llm === 'ready' || llm === 'loading' || llm === 'unreachable') {
          setStatus(llm);
        } else {
          setStatus('unknown');
        }
      } catch {
        if (!cancelled) setStatus('unreachable');
      }
    };

    void poll();
    const id = window.setInterval(() => void poll(), 10_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  // Highlight whichever section owns the middle of the viewport.
  useEffect(() => {
    const ids = ['hero', ...LINKS.map((l) => l.id)];
    const sections = ids
      .map((id) => document.getElementById(id))
      .filter((el): el is HTMLElement => el !== null);
    if (sections.length === 0) return;

    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActive(entry.target.id);
        }
      },
      { rootMargin: '-45% 0px -45% 0px', threshold: 0 },
    );
    sections.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-40 flex justify-center px-4">
      <motion.nav
        initial={{ opacity: 0, y: -20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: DUR.panel, ease: outExpo, delay: 0.35 }}
        className="glass pointer-events-auto flex max-w-fit items-center gap-1 rounded-full py-2 pl-4 pr-2 sm:gap-2 sm:pl-5"
        aria-label="Primary"
      >
        <button
          type="button"
          onClick={() => scrollToSection('hero')}
          className="font-display text-sm font-medium tracking-[0.14em] text-ink transition-opacity duration-200 hover:opacity-70"
        >
          SYNTH·SIGHT
        </button>

        <span className="mx-1 hidden h-4 w-px bg-line sm:block" aria-hidden="true" />

        <ul className="hidden items-center gap-1 sm:flex">
          {LINKS.map((link) => {
            const isActive = active === link.id;
            return (
              <li key={link.id}>
                <a
                  href={`#${link.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection(link.id);
                  }}
                  aria-current={isActive ? 'true' : undefined}
                  className={`relative block rounded-full px-3 py-1.5 text-sm transition-colors duration-200 ${
                    isActive ? 'text-ink' : 'text-muted hover:text-ink'
                  }`}
                >
                  {isActive && (
                    <motion.span
                      layoutId="nav-active-pill"
                      className="absolute inset-0 rounded-full bg-accent/15 ring-1 ring-accent/30"
                      transition={{ duration: DUR.micro, ease: outExpo }}
                    />
                  )}
                  <span className="relative">{link.label}</span>
                </a>
              </li>
            );
          })}
        </ul>

        <span
          title={STATUS_TEXT[status]}
          className="ml-1 flex items-center gap-2 rounded-full border border-line bg-white/[0.03] px-3 py-1.5"
        >
          <StatusDot status={status} />
          <span className="hidden text-[0.7rem] uppercase tracking-[0.14em] text-muted md:inline">
            {STATUS_LABEL[status]}
          </span>
        </span>
      </motion.nav>
    </div>
  );
}

export default Nav;
