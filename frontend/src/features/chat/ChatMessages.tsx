import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { EASES, DUR } from '../../lib/motion';
import type { ChatUiMessage } from './useChat';

interface ChatMessagesProps {
  messages: ChatUiMessage[];
  isStreaming: boolean;
  /** Suggestion chips rendered in the empty state. */
  suggestions: string[];
  onSuggestion: (text: string) => void;
}

/** Distance from the bottom (px) within which we consider the user "pinned". */
const STICK_THRESHOLD = 72;

const CARET_STYLES = `
@keyframes synth-caret-blink { 0%, 45% { opacity: 1; } 55%, 100% { opacity: 0; } }
.synth-caret {
  display: inline-block;
  width: 0.5ch;
  height: 1em;
  margin-left: 0.15em;
  vertical-align: -0.15em;
  background: #7c5cff;
  border-radius: 1px;
  animation: synth-caret-blink 1s steps(1, end) infinite;
}
@media (prefers-reduced-motion: reduce) { .synth-caret { animation: none; } }
`;

export function ChatMessages({
  messages,
  isStreaming,
  suggestions,
  onSuggestion,
}: ChatMessagesProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const pinnedRef = useRef(true);
  pinnedRef.current = pinned;

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setPinned(distance <= STICK_THRESHOLD);
  }, []);

  // Follow new tokens only while the user has not scrolled away.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !pinnedRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setPinned(true);
  }, []);

  const lastId = messages.length > 0 ? messages[messages.length - 1].id : null;

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const id = 'synth-chat-caret-styles';
    if (document.getElementById(id)) return;
    const tag = document.createElement('style');
    tag.id = id;
    tag.textContent = CARET_STYLES;
    document.head.appendChild(tag);
  }, []);

  const isEmpty = messages.length === 0;

  return (
    <div className="relative">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Conversation"
        className="max-h-[60vh] min-h-[260px] overflow-y-auto overscroll-contain px-1 py-2 flex flex-col gap-4"
      >
        {isEmpty ? (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: DUR.panel, ease: EASES.outExpo }}
            className="flex flex-col items-start gap-4 py-8"
          >
            <p className="text-muted text-[length:var(--fs-sm)] max-w-prose">
              Nothing said yet. Every message you send carries the current webcam frame and
              your tracked skeleton along with it.
            </p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSuggestion(s)}
                  className="rounded-full border border-line bg-white/[0.03] px-4 py-2 text-[length:var(--fs-sm)] text-muted transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-accent hover:text-ink hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {s}
                </button>
              ))}
            </div>
          </motion.div>
        ) : null}

        <AnimatePresence initial={false}>
          {messages.map((m) => {
            const streamingThis = isStreaming && m.id === lastId && m.role === 'assistant';
            const isUser = m.role === 'user';
            return (
              <motion.div
                key={m.id}
                layout="position"
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: DUR.micro, ease: EASES.outExpo }}
                className={`flex flex-col gap-1.5 ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={[
                    'max-w-[85%] rounded-2xl px-4 py-3 text-[length:var(--fs-body)] leading-relaxed whitespace-pre-wrap break-words',
                    isUser
                      ? 'bg-accent/15 border border-accent/30 text-ink'
                      : m.isError
                        ? 'glass border-rose/40 text-rose'
                        : 'glass text-ink',
                  ].join(' ')}
                >
                  {m.content}
                  {streamingThis ? (
                    <span className="synth-caret" aria-hidden="true" />
                  ) : null}
                  {streamingThis && m.content.length === 0 ? (
                    <span className="sr-only">Generating response</span>
                  ) : null}
                </div>
                {!isUser && m.hadFrame && !m.isError ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-white/[0.03] px-2.5 py-1 text-xs text-muted">
                    <span aria-hidden="true">👁</span> saw your camera
                  </span>
                ) : null}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {!pinned && !isEmpty ? (
          <motion.button
            type="button"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: DUR.micro, ease: EASES.outExpo }}
            onClick={jumpToBottom}
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-line bg-surface/90 px-3.5 py-1.5 text-xs text-muted backdrop-blur-[12px] transition-colors hover:border-accent hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Jump to latest ↓
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
