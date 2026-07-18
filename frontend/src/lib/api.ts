/**
 * The single client for the SYNTH·SIGHT backend.
 *
 * Every type here mirrors a Pydantic model in `backend/app/schemas.py`. Every
 * path is relative to '/api', which is what makes the same file work unchanged
 * in both modes:
 *   - demo: http://localhost:8000 — FastAPI serves the bundle, same origin
 *   - dev:  http://localhost:5173 — vite proxies /api to :8000
 * No absolute origins, ever. (And always browse via localhost: a LAN IP is an
 * insecure context and getUserMedia dies.)
 */

const API_BASE = '/api';

/* ==========================================================================
 * Types — mirrored from backend/app/schemas.py
 * ======================================================================== */

export interface HealthResponse {
  status: string;
  /** 'ready' = model loaded · 'loading' = weights still mmapping · 'unreachable' = container down */
  llm: 'ready' | 'loading' | 'unreachable';
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** One landmark as sent to the VLM: canonical BlazePose name + normalized coords. */
export interface PoseLandmarkDTO {
  name: string;
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface PosePayload {
  landmarks: PoseLandmarkDTO[];
  /** 1-3 sentence English posture description built browser-side. */
  summary: string;
}

export interface ChatStreamRequest {
  message: string;
  /** Full local history; the backend trims to the last 6 turns (4096-token ctx). */
  history?: ChatMessage[];
  /** Full data URI ('data:image/jpeg;base64,...'), already downscaled to 768px. */
  image_base64?: string | null;
  pose?: PosePayload | null;
}

export interface MetricResult {
  raw: number;
  score: number;
  description: string;
  applicable: boolean;
}

export interface ScoreV1Response {
  metrics: Record<string, MetricResult>;
  composite: number;
  weights: Record<string, number>;
}

export interface JudgeScoresV1 {
  composition: number;
  color_harmony: number;
  detail_craft: number;
  balance_symmetry: number;
  originality_impact: number;
}

export interface JudgeV1Response {
  metric_commentary: string;
  critique: string;
  scores: JudgeScoresV1;
  confidence: number;
  llm_composite: number;
  blended_composite: number;
}

export interface AxisResult {
  raw: number;
  score: number;
  description: string;
}

export type SimilarityAxis = 'structure' | 'perceptual' | 'semantic' | 'shape';

export interface ScoreV2Response {
  axes: Record<string, AxisResult>;
  composite: number;
  weights: Record<string, number>;
}

export interface JudgeScoresV2 {
  subject_fidelity: number;
  proportion_accuracy: number;
  color_tonal_fidelity: number;
  detail_translation: number;
  overall_likeness: number;
}

export interface JudgeV2Response {
  metric_commentary: string;
  critique: string;
  scores: JudgeScoresV2;
  confidence: number;
  llm_composite: number;
  blended_composite: number;
}

export interface StreamHandlers {
  onToken: (delta: string) => void;
  onDone: () => void;
  onError: (msg: string) => void;
}

/* ==========================================================================
 * Internals
 * ======================================================================== */

/** FastAPI errors are `{"detail": ...}`. Pull a human string out of anything. */
async function serverDetail(res: Response): Promise<string> {
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return `${res.status} ${res.statusText || 'request failed'}`;
  }

  const detail = (body as { detail?: unknown } | null)?.detail;
  if (typeof detail === 'string' && detail.length > 0) return detail;
  if (Array.isArray(detail)) {
    // pydantic validation errors: [{loc, msg, type}, ...]
    const msgs = detail
      .map((d) => (d && typeof d === 'object' ? (d as { msg?: unknown }).msg : null))
      .filter((m): m is string => typeof m === 'string');
    if (msgs.length) return msgs.join('; ');
  }
  if (detail != null) return JSON.stringify(detail);
  return `${res.status} ${res.statusText || 'request failed'}`;
}

function isAbort(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  );
}

async function postForm<T>(path: string, form: FormData): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { method: 'POST', body: form });
  } catch {
    // Never set Content-Type by hand on FormData — the browser must add the
    // multipart boundary itself.
    throw new Error('Could not reach the backend — is the stack running on localhost:8000?');
  }
  if (!res.ok) throw new Error(await serverDetail(res));
  return (await res.json()) as T;
}

/* ==========================================================================
 * Endpoints
 * ======================================================================== */

/** GET /api/health — cheap enough to poll every 10s (backend probes the VLM with a 2s timeout). */
export async function getHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/health`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(await serverDetail(res));
  return (await res.json()) as HealthResponse;
}

/**
 * POST /api/chat/stream — SSE.
 *
 * Resolves when the stream is finished (normally, on abort, or after an error
 * has been reported to `handlers`). It never throws: every failure arrives via
 * onError, so callers can wire this straight into UI state.
 *
 * Wire format (sse-starlette, ping=15):
 *   event: token\ndata: {"delta":"..."}\n\n
 *   event: done\ndata: {"ok":true}\n\n
 *   event: error\ndata: {"error":"llm_timeout|llm_unreachable|llm_error"}\n\n
 *   : ping                                  <- comment lines, ignored
 */
export async function streamChat(
  req: ChatStreamRequest,
  handlers: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  const body = JSON.stringify({
    message: req.message,
    history: req.history ?? [],
    image_base64: req.image_base64 ?? null,
    pose: req.pose ?? null,
  });

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body,
      signal,
    });
  } catch (err) {
    if (isAbort(err)) {
      handlers.onDone();
      return;
    }
    handlers.onError('llm_unreachable');
    return;
  }

  if (!res.ok) {
    handlers.onError(await serverDetail(res));
    return;
  }
  if (!res.body) {
    handlers.onError('llm_error');
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let settled = false; // a 'done' or 'error' event has already been dispatched

  /** Handle one complete SSE line. Returns true when the stream should stop. */
  const consumeLine = (rawLine: string): boolean => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

    // Blank line = end of an event block: reset the event name for the next one.
    if (line === '') {
      eventName = 'message';
      return false;
    }
    // ':' prefix = comment. sse-starlette's ping=15 keepalive arrives as one.
    if (line.startsWith(':')) return false;

    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
      return false;
    }

    if (line.startsWith('data:')) {
      // Per spec exactly one leading space after the colon is stripped.
      let data = line.slice(5);
      if (data.startsWith(' ')) data = data.slice(1);

      if (eventName === 'token') {
        try {
          const parsed = JSON.parse(data) as { delta?: unknown };
          if (typeof parsed.delta === 'string' && parsed.delta.length > 0) {
            handlers.onToken(parsed.delta);
          }
        } catch {
          // A malformed token frame must not kill an otherwise good stream.
        }
        return false;
      }

      if (eventName === 'done') {
        settled = true;
        handlers.onDone();
        return true;
      }

      if (eventName === 'error') {
        let msg = 'llm_error';
        try {
          const parsed = JSON.parse(data) as { error?: unknown };
          if (typeof parsed.error === 'string' && parsed.error) msg = parsed.error;
        } catch {
          /* keep the generic code */
        }
        settled = true;
        handlers.onError(msg);
        return true;
      }
    }

    return false;
  };

  try {
    let stop = false;
    while (!stop) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });

      let nl: number;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (consumeLine(line)) {
          stop = true;
          break;
        }
      }
    }

    // Trailing bytes with no final newline (server closed mid-line).
    if (!stop && buffer.length > 0) consumeLine(buffer);
  } catch (err) {
    if (!settled) {
      // An abort is a user action (the Stop button), not a failure.
      if (isAbort(err)) handlers.onDone();
      else handlers.onError('llm_error');
      settled = true;
    }
  } finally {
    // Releasing the lock lets the browser tear down the underlying connection,
    // which is what actually stops the GPU generating for an abandoned turn.
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
  }

  // Stream ended without an explicit 'done' (e.g. container restarted): the
  // caller still needs its isStreaming flag cleared.
  if (!settled) handlers.onDone();
}

/** POST /api/score/v1 — multipart field 'image'. 12 deterministic metrics. */
export async function postScoreV1(image: File): Promise<ScoreV1Response> {
  const form = new FormData();
  form.append('image', image);
  return postForm<ScoreV1Response>('/score/v1', form);
}

/** POST /api/judge/v1 — the image plus the metrics the critic must argue with. */
export async function postJudgeV1(image: File, metrics: ScoreV1Response): Promise<JudgeV1Response> {
  const form = new FormData();
  form.append('image', image);
  form.append('metrics', JSON.stringify(metrics));
  return postForm<JudgeV1Response>('/judge/v1', form);
}

/** POST /api/score/v2 — multipart fields 'reference' (photo) and 'rendition' (drawing). */
export async function postScoreV2(reference: File, rendition: File): Promise<ScoreV2Response> {
  const form = new FormData();
  form.append('reference', reference);
  form.append('rendition', rendition);
  return postForm<ScoreV2Response>('/score/v2', form);
}

/** POST /api/judge/v2 — reference is always image A, rendition always image B. */
export async function postJudgeV2(
  reference: File,
  rendition: File,
  metrics: ScoreV2Response,
): Promise<JudgeV2Response> {
  const form = new FormData();
  form.append('reference', reference);
  form.append('rendition', rendition);
  form.append('metrics', JSON.stringify(metrics));
  return postForm<JudgeV2Response>('/judge/v2', form);
}
