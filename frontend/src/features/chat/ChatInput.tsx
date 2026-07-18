import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { NeonButton } from '../../components/ui';

interface ChatInputProps {
  isStreaming: boolean;
  disabled?: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
}

/** Auto-grow ceiling, in lines of text. */
const MAX_LINES = 4;
const LINE_HEIGHT_PX = 24;
const VERTICAL_PADDING_PX = 24;

export function ChatInput({ isStreaming, disabled = false, onSend, onCancel }: ChatInputProps) {
  const [value, setValue] = useState('');
  const taRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow: collapse to measure the true content height, then clamp to 4 lines.
  useLayoutEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = MAX_LINES * LINE_HEIGHT_PX + VERTICAL_PADDING_PX;
    const next = Math.min(el.scrollHeight, max);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [value]);

  const submit = useCallback(() => {
    const text = value.trim();
    if (!text || isStreaming || disabled) return;
    onSend(text);
    setValue('');
  }, [value, isStreaming, disabled, onSend]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // Enter sends; Shift+Enter (and IME composition) inserts a newline.
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        submit();
      }
    },
    [submit],
  );

  const canSend = value.trim().length > 0 && !disabled;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex items-end gap-3"
    >
      <div className="flex-1 rounded-2xl border border-line bg-white/[0.03] px-4 py-3 transition-colors duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-within:border-accent">
        <textarea
          ref={taRef}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask it what you're doing…"
          aria-label="Message"
          className="block w-full resize-none bg-transparent text-[length:var(--fs-body)] leading-6 text-ink placeholder:text-muted focus:outline-none disabled:opacity-40"
        />
      </div>

      {isStreaming ? (
        // NeonButton owns the locked shape/motion; the rose tint marks "stop".
        <div className="[&>button]:bg-rose! [&>button]:text-void! [&>button]:shadow-[0_0_24px_rgba(255,92,138,0.4)]!">
          <NeonButton variant="primary" type="button" onClick={onCancel}>
            Stop
          </NeonButton>
        </div>
      ) : (
        <NeonButton variant="primary" type="submit" disabled={!canSend}>
          Send
        </NeonButton>
      )}
    </form>
  );
}
