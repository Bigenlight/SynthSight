import { useCallback, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { CSS_EASES, DUR } from '../../lib/motion';

export interface DropzoneProps {
  label: string;
  onFile: (f: File) => void;
  previewUrl?: string | null;
  /** Standard accept string. Defaults to any image. */
  accept?: string;
}

/**
 * Does `file` satisfy an `accept` attribute string?
 * Handles the three legal token forms: '.ext', 'type/subtype', and 'type/*'.
 */
function matchesAccept(file: File, accept: string): boolean {
  const tokens = accept
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);

  if (tokens.length === 0) return true;

  const mime = (file.type || '').toLowerCase();
  const name = file.name.toLowerCase();

  return tokens.some((token) => {
    if (token === '*' || token === '*/*') return true;
    if (token.startsWith('.')) return name.endsWith(token);
    if (token.endsWith('/*')) {
      const prefix = token.slice(0, -1); // 'image/*' -> 'image/'
      return mime.startsWith(prefix);
    }
    return mime === token;
  });
}

/**
 * Image intake surface: click to browse, drag to drop, Enter/Space to browse.
 * Rejects files that don't match `accept` and says so, rather than silently
 * swallowing them.
 */
export function Dropzone({ label, onFile, previewUrl, accept = 'image/*' }: DropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<string | null>(null);
  // Nested children fire dragleave; count enters/leaves so the highlight is stable.
  const dragDepth = useRef(0);

  const take = useCallback(
    (file: File | undefined | null) => {
      if (!file) return;
      if (!matchesAccept(file, accept)) {
        setRejected(`"${file.name}" isn't an accepted file type (${accept})`);
        return;
      }
      setRejected(null);
      onFile(file);
    },
    [accept, onFile],
  );

  const browse = useCallback(() => inputRef.current?.click(), []);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
        e.preventDefault();
        browse();
      }
    },
    [browse],
  );

  const onDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current += 1;
    setDragging(true);
  }, []);

  const onDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    // Required, or the browser navigates to the dropped file instead.
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }, []);

  const onDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }, []);

  const onDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth.current = 0;
      setDragging(false);
      take(e.dataTransfer?.files?.[0]);
    },
    [take],
  );

  const border = dragging ? 'border-accent bg-accent/5' : 'border-line hover:border-accent hover:bg-accent/5';

  return (
    <div className="flex w-full flex-col gap-2">
      <div
        role="button"
        tabIndex={0}
        aria-label={previewUrl ? `${label} — replace image` : `${label} — choose or drop an image`}
        onClick={browse}
        onKeyDown={onKeyDown}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        className={`relative flex min-h-[220px] w-full cursor-pointer select-none flex-col items-center justify-center gap-3 rounded-2xl border border-dashed p-4 text-center ${border}`}
        style={{ transition: `border-color ${DUR.micro}s ${CSS_EASES.outExpo}, background-color ${DUR.micro}s ${CSS_EASES.outExpo}` }}
      >
        {previewUrl ? (
          <>
            <img
              src={previewUrl}
              alt={label}
              className="max-h-[300px] w-full rounded-xl object-contain"
              draggable={false}
            />
            <span className="glass absolute left-3 top-3 rounded-full px-3 py-1 text-xs font-medium text-ink">
              {label}
            </span>
          </>
        ) : (
          <>
            <svg
              width="28"
              height="28"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={dragging ? 'text-accent' : 'text-muted'}
              aria-hidden="true"
            >
              <path d="M12 16V4" />
              <path d="m7 9 5-5 5 5" />
              <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
            </svg>
            <span className="font-display text-ink text-base font-medium">{label}</span>
            <span className="text-muted text-xs">
              {dragging ? 'Drop to upload' : 'Drop an image here, or click to browse'}
            </span>
          </>
        )}

        <input
          ref={inputRef}
          type="file"
          accept={accept}
          className="hidden"
          // The input lives inside a role=button; its own click must not bubble
          // back out and re-open the picker.
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            take(e.target.files?.[0]);
            // Reset so re-selecting the same file still fires onChange.
            e.target.value = '';
          }}
        />
      </div>

      {rejected ? (
        <p className="text-rose text-xs" role="alert">
          {rejected}
        </p>
      ) : null}
    </div>
  );
}

export default Dropzone;
