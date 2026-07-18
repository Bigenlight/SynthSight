import { AnimatePresence, motion } from 'motion/react';
import { GlassPanel, SectionHeading, NeonButton } from '../../components/ui';
import { EASES, DUR } from '../../lib/motion';
import { ChatMessages } from './ChatMessages';
import { ChatInput } from './ChatInput';
import { useChat } from './useChat';
import type { ChatOptions } from './useChat';

const SUGGESTIONS = [
  'What am I doing right now?',
  'Describe my pose like a sports commentator',
  "What's in my background?",
];

interface ToggleChipProps {
  label: string;
  active: boolean;
  disabled?: boolean;
  hint: string;
  onToggle: () => void;
}

function ToggleChip({ label, active, disabled = false, hint, onToggle }: ToggleChipProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      aria-label={hint}
      title={hint}
      disabled={disabled}
      onClick={onToggle}
      className={[
        'inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[length:var(--fs-sm)]',
        'transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        disabled ? 'opacity-40 pointer-events-none' : '',
        active
          ? 'border-accent/50 bg-accent/15 text-ink'
          : 'border-line bg-white/[0.02] text-muted hover:border-accent/40 hover:text-ink',
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'h-1.5 w-1.5 rounded-full transition-colors duration-200',
          active ? 'bg-mint' : 'bg-white/20',
        ].join(' ')}
      />
      {label}
    </button>
  );
}

/** Maps the SSE error codes from ws-be-chat onto human copy. */
function errorNotice(code: string): { title: string; body: string } {
  if (code === 'llm_unreachable') {
    return {
      title: 'The local VLM is still warming up',
      body: 'The model container needs ~1-3 minutes after first start — 6.2GB of Qwen3-VL-8B has to land on the GPU before it can answer.',
    };
  }
  if (code === 'llm_timeout') {
    return {
      title: 'The model took too long',
      body: 'Generation timed out. The first vision turn after a cold start is the slowest one — try again.',
    };
  }
  return {
    title: 'The model container errored',
    body: 'The generation failed upstream. Retry the message; if it keeps failing, check the llm container logs.',
  };
}

export function ChatSection() {
  const {
    messages,
    isStreaming,
    options,
    lastError,
    cameraLive,
    toggleOption,
    send,
    cancel,
    retryLast,
  } = useChat();

  const notice = lastError ? errorNotice(lastError) : null;

  const chips: { key: keyof ChatOptions; label: string; hint: string }[] = [
    {
      key: 'includeFrame',
      label: 'send frame',
      hint: 'Attach one downscaled webcam frame (768px, JPEG) to each message',
    },
    {
      key: 'includePose',
      label: 'send pose',
      hint: 'Attach your tracked skeleton as named keypoints plus a posture summary',
    },
  ];

  return (
    <section id="chat" className="relative min-h-screen w-full px-6 py-24 md:py-32">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-12">
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: DUR.section, ease: EASES.outExpo }}
        >
          <SectionHeading
            eyebrow="QWEN3-VL-8B · RUNNING IN DOCKER ON YOUR GPU"
            title="A chatbot with eyes"
            description="It receives your live webcam frame and your tracked pose with every message — ask it what you're doing."
          />
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 32 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-100px' }}
          transition={{ duration: DUR.section, ease: EASES.outExpo, delay: 0.1 }}
          className="mx-auto w-full max-w-3xl"
        >
          <GlassPanel glow className="flex flex-col gap-5 p-5 md:p-6">
            <ChatMessages
              messages={messages}
              isStreaming={isStreaming}
              suggestions={SUGGESTIONS}
              onSuggestion={send}
            />

            <AnimatePresence>
              {notice ? (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: DUR.panel, ease: EASES.outExpo }}
                  className="overflow-hidden"
                >
                  <div className="glass flex flex-col gap-3 border-rose/40 bg-rose/5 p-4 md:flex-row md:items-center md:justify-between">
                    <div className="flex flex-col gap-1">
                      <p className="font-display text-[length:var(--fs-body)] text-ink">
                        {notice.title}
                      </p>
                      <p className="max-w-prose text-[length:var(--fs-sm)] text-muted">
                        {notice.body}
                      </p>
                    </div>
                    <div className="shrink-0">
                      <NeonButton variant="ghost" onClick={retryLast}>
                        Retry
                      </NeonButton>
                    </div>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                {chips.map((c) => (
                  <ToggleChip
                    key={c.key}
                    label={c.label}
                    hint={c.hint}
                    active={options[c.key]}
                    onToggle={() => toggleOption(c.key)}
                  />
                ))}
                {!cameraLive ? (
                  <span className="text-[length:var(--fs-sm)] text-muted">
                    start the camera in the section above to give it eyes
                  </span>
                ) : null}
              </div>

              <ChatInput isStreaming={isStreaming} onSend={send} onCancel={cancel} />
            </div>
          </GlassPanel>
        </motion.div>
      </div>
    </section>
  );
}
