import type { ReactNode } from 'react';
import { ApiError } from '../api.ts';

/** Quiet by design: a loading state should not perform activity. */
export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="state">
      <span className="state__pulse" aria-hidden="true" />
      <span className="muted">{label}…</span>
    </div>
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: ReactNode }) {
  return (
    <div className="state state--empty">
      <p className="state__title">{title}</p>
      {detail && <p className="muted">{detail}</p>}
    </div>
  );
}

/**
 * The API may simply not be running yet. That is an operational fact, stated
 * plainly with the fix — not a red wall, and never a blank screen.
 */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const offline = error instanceof ApiError && error.status === 0;
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <div className={`state state--error ${offline ? 'is-offline' : ''}`}>
      <p className="state__title">{offline ? 'The API is not responding' : 'Could not load this'}</p>
      <p className="muted">{message}</p>
      {offline && (
        <p className="muted state__hint">
          Start the backing services and the API: <code>make up</code> then <code>npm run dev</code>.
        </p>
      )}
      {onRetry && (
        <button type="button" className="btn btn--ghost" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
