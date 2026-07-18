import { scrollToSection } from './SmoothScroll';

const LINKS = [
  { id: 'pose', label: 'Pose' },
  { id: 'chat', label: 'Chat' },
  { id: 'score', label: 'Score' },
  { id: 'compare', label: 'Compare' },
] as const;

const STACK = ['Qwen3-VL-8B', 'MediaPipe', 'Three.js'];

export function Footer() {
  return (
    <footer className="relative border-t border-line px-6 py-12">
      <div className="mx-auto flex max-w-[1200px] flex-col items-center gap-8 md:flex-row md:items-start md:justify-between">
        <div className="flex flex-col items-center gap-3 md:items-start">
          <button
            type="button"
            onClick={() => scrollToSection('hero')}
            className="font-display text-sm font-medium tracking-[0.14em] text-ink transition-opacity duration-200 hover:opacity-70"
          >
            SYNTH·SIGHT
          </button>
          <p
            className="text-center text-muted md:text-left"
            style={{ fontSize: 'var(--fs-sm)' }}
          >
            Built by Claude Code
            <span className="mx-2 text-line" aria-hidden="true">
              ·
            </span>
            Everything on this page runs on localhost
          </p>
          <ul className="flex flex-wrap items-center justify-center gap-2">
            {STACK.map((item) => (
              <li
                key={item}
                className="rounded-full border border-line bg-white/[0.03] px-3 py-1 text-[0.7rem] uppercase tracking-[0.14em] text-muted"
              >
                {item}
              </li>
            ))}
          </ul>
        </div>

        <nav aria-label="Footer">
          <ul className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2">
            {LINKS.map((link) => (
              <li key={link.id}>
                <a
                  href={`#${link.id}`}
                  onClick={(e) => {
                    e.preventDefault();
                    scrollToSection(link.id);
                  }}
                  className="text-muted transition-colors duration-200 hover:text-ink"
                  style={{ fontSize: 'var(--fs-sm)' }}
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </footer>
  );
}

export default Footer;
