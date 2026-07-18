import { useCallback, useEffect, useRef, useState } from 'react';
import { streamChat } from '../../lib/api';
import type { ChatStreamRequest } from '../../lib/api';
import { captureFrameDataUri, buildPoseSummary, usePoseStore } from '../pose';

export type ChatRole = 'user' | 'assistant';

export interface ChatUiMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** True when a live webcam frame was attached to this turn. */
  hadFrame: boolean;
  /** True when this assistant message is an error placeholder. */
  isError: boolean;
}

export interface ChatOptions {
  includeFrame: boolean;
  includePose: boolean;
}

export interface UseChat {
  messages: ChatUiMessage[];
  isStreaming: boolean;
  options: ChatOptions;
  /** Last transport-level error code emitted by the SSE stream, e.g. 'llm_unreachable'. */
  lastError: string | null;
  /** True while the pose feature reports a live camera stream. */
  cameraLive: boolean;
  setOption: (key: keyof ChatOptions, value: boolean) => void;
  toggleOption: (key: keyof ChatOptions) => void;
  send: (text: string) => Promise<void>;
  cancel: () => void;
  retryLast: () => Promise<void>;
  dismissError: () => void;
}

const ERROR_TEXT: Record<string, string> = {
  llm_unreachable:
    'I could not reach the local model container. It is either still warming up or not running.',
  llm_timeout: 'The model took too long to answer and the request timed out.',
  llm_error: 'The model container returned an error while generating.',
};

function errorText(code: string): string {
  return ERROR_TEXT[code] ?? `Something went wrong while streaming (${code}).`;
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

/**
 * Owns the chat transcript, the per-turn webcam/pose context capture, and the
 * SSE stream lifecycle.
 *
 * Token deltas arrive at ~100+ tok/s. Committing each one to React state would
 * thrash the reconciler, so deltas accumulate in a ref and are flushed to state
 * at most once per animation frame.
 */
export function useChat(): UseChat {
  const [messages, setMessages] = useState<ChatUiMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [options, setOptions] = useState<ChatOptions>({
    includeFrame: true,
    includePose: true,
  });
  const [lastError, setLastError] = useState<string | null>(null);

  const poseStatus = usePoseStore((s) => s.status);
  const cameraLive = poseStatus === 'running';

  // Mirror of state that the async send() closure and the rAF flusher read.
  const messagesRef = useRef<ChatUiMessage[]>(messages);
  messagesRef.current = messages;

  const optionsRef = useRef(options);
  optionsRef.current = options;

  const cameraLiveRef = useRef(cameraLive);
  cameraLiveRef.current = cameraLive;

  const abortRef = useRef<AbortController | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const bufferRef = useRef('');
  const rafRef = useRef<number | null>(null);
  const lastPromptRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      abortRef.current?.abort();
    };
  }, []);

  const flush = useCallback(() => {
    rafRef.current = null;
    const id = activeIdRef.current;
    if (id === null || !mountedRef.current) return;
    const text = bufferRef.current;
    setMessages((prev) =>
      prev.map((m) => (m.id === id ? (m.content === text ? m : { ...m, content: text }) : m)),
    );
  }, []);

  const scheduleFlush = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(flush);
  }, [flush]);

  const finishStream = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    flush();
    activeIdRef.current = null;
    bufferRef.current = '';
    abortRef.current = null;
    if (mountedRef.current) setIsStreaming(false);
  }, [flush]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  /**
   * Runs one full turn. `trim` maps the current transcript to the transcript
   * this turn should build on (identity for a normal send, drop-the-failed-turn
   * for a retry) — passing it in avoids reading a stale messagesRef after a
   * setState that has not re-rendered yet.
   */
  const runTurn = useCallback(
    async (text: string, trim: (prev: ChatUiMessage[]) => ChatUiMessage[]) => {
      const prompt = text.trim();
      if (!prompt || abortRef.current) return;

      lastPromptRef.current = prompt;
      setLastError(null);

      const opts = optionsRef.current;

      // (1) One frame per turn, captured at send time — never continuously.
      let imageBase64: string | null = null;
      if (opts.includeFrame && cameraLiveRef.current) {
        try {
          imageBase64 = await captureFrameDataUri(768, 0.8);
        } catch {
          imageBase64 = null;
        }
      }

      // (2) Pose context as text — cheaper and more reliable than pixels alone.
      let pose: ChatStreamRequest['pose'] = null;
      if (opts.includePose && cameraLiveRef.current) {
        try {
          pose = buildPoseSummary();
        } catch {
          pose = null;
        }
      }

      // History is the transcript *before* this turn, plain text only. The hook
      // sends the full local list; the backend trims to the last 6 messages.
      const base = trim(messagesRef.current);
      const history = base
        .filter((m) => !m.isError && m.content.length > 0)
        .map((m) => ({ role: m.role, content: m.content }));

      // (3) User message + an empty assistant message to stream into.
      const userMsg: ChatUiMessage = {
        id: nextId('u'),
        role: 'user',
        content: prompt,
        hadFrame: imageBase64 !== null,
        isError: false,
      };
      const assistantId = nextId('a');
      const assistantMsg: ChatUiMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        hadFrame: imageBase64 !== null,
        isError: false,
      };
      setMessages((prev) => [...trim(prev), userMsg, assistantMsg]);

      const controller = new AbortController();
      abortRef.current = controller;
      activeIdRef.current = assistantId;
      bufferRef.current = '';
      setIsStreaming(true);

      const req: ChatStreamRequest = {
        message: prompt,
        history,
        image_base64: imageBase64,
        pose,
      };

      let errored = false;

      try {
        await streamChat(
          req,
          {
            onToken: (delta: string) => {
              bufferRef.current += delta;
              scheduleFlush();
            },
            onDone: () => {
              /* handled in finally */
            },
            onError: (msg: string) => {
              errored = true;
              if (rafRef.current !== null) {
                cancelAnimationFrame(rafRef.current);
                rafRef.current = null;
              }
              // Detach the stream target BEFORE writing the error text, so the
              // final flush() in finishStream() cannot overwrite it with the
              // (possibly empty) token buffer.
              activeIdRef.current = null;
              const code = msg || 'llm_error';
              if (!mountedRef.current) return;
              setLastError(code);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? { ...m, content: errorText(code), isError: true }
                    : m,
                ),
              );
            },
          },
          controller.signal,
        );
      } catch (err) {
        const aborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError');
        if (!aborted && !errored) {
          errored = true;
          activeIdRef.current = null; // see note in onError
          const code = 'llm_unreachable';
          if (mountedRef.current) {
            setLastError(code);
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId && m.content.length === 0
                  ? { ...m, content: errorText(code), isError: true }
                  : m,
              ),
            );
          }
        }
      } finally {
        const wasAborted = controller.signal.aborted;
        finishStream();
        // A cancelled turn keeps whatever tokens already landed; if none did,
        // drop the empty assistant bubble so the transcript stays clean.
        if (wasAborted && !errored && mountedRef.current) {
          setMessages((prev) =>
            prev.filter((m) => !(m.id === assistantId && m.content.length === 0)),
          );
        }
      }
    },
    [finishStream, scheduleFlush],
  );

  const identity = useCallback((prev: ChatUiMessage[]) => prev, []);

  const send = useCallback(
    (text: string) => runTurn(text, identity),
    [runTurn, identity],
  );

  /** Drops the failed turn (assistant error bubble + its user message) and resends it. */
  const dropFailedTurn = useCallback((prev: ChatUiMessage[]) => {
    const next = [...prev];
    while (next.length > 0 && next[next.length - 1].role === 'assistant') next.pop();
    if (next.length > 0 && next[next.length - 1].role === 'user') next.pop();
    return next;
  }, []);

  const retryLast = useCallback(async () => {
    const prompt = lastPromptRef.current;
    setLastError(null);
    if (!prompt) return;
    await runTurn(prompt, dropFailedTurn);
  }, [runTurn, dropFailedTurn]);

  const setOption = useCallback((key: keyof ChatOptions, value: boolean) => {
    setOptions((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
  }, []);

  const toggleOption = useCallback((key: keyof ChatOptions) => {
    setOptions((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const dismissError = useCallback(() => setLastError(null), []);

  return {
    messages,
    isStreaming,
    options,
    lastError,
    cameraLive,
    setOption,
    toggleOption,
    send,
    cancel,
    retryLast,
    dismissError,
  };
}
