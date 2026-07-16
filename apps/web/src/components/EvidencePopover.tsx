import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ReliabilityBadge } from './Badge.tsx';
import type { Reliability } from '../api.ts';

export interface Evidence {
  quote: string | null;
  title: string | null;
  section_ref: string | null;
  attribution?: string | null;
  reliability?: Reliability | null;
  /** The corpus's own signal, passed through — never a number we invented. */
  confidence?: string | null;
}

interface Props {
  /** The trigger: a citation marker, a score, a claim. Anything interrogable. */
  children: ReactNode;
  evidence: Evidence;
  variant?: 'marker' | 'inline';
  align?: 'left' | 'right';
}

/**
 * Principle 1: every number can be interrogated — the evidence is one
 * interaction away and never a dead end. This is the component that keeps that
 * promise, so it is deliberately the *only* way a score or a claim is shown.
 * If a number can't produce an Evidence object, it doesn't get rendered.
 */
export function EvidencePopover({ children, evidence, variant = 'marker', align = 'left' }: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const hasQuote = Boolean(evidence.quote);

  return (
    <span className="eviwrap" ref={wrapRef}>
      <button
        type="button"
        className={`evitrigger evitrigger--${variant} ${open ? 'is-open' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {children}
      </button>

      {open && (
        <span className={`evipop evipop--${align}`} role="dialog">
          <span className="evipop__head">
            <span className="eyebrow">Source passage</span>
            {evidence.reliability !== undefined && (
              <ReliabilityBadge value={evidence.reliability ?? null} />
            )}
          </span>

          {hasQuote ? (
            <blockquote className="quote evipop__quote">“{evidence.quote}”</blockquote>
          ) : (
            /* No quote is not a blank space — it is a finding, and it is stated. */
            <p className="evipop__nogap">
              No source passage is attached to this claim. Treat it as unsupported.
            </p>
          )}

          <span className="evipop__meta">
            {evidence.attribution && (
              <span>
                <span className="muted">Asserted by </span>
                {evidence.attribution}
              </span>
            )}
            <span>
              <span className="muted">Document </span>
              {evidence.title ?? 'unknown'}
              {evidence.section_ref ? ` · ${evidence.section_ref}` : ''}
            </span>
            {evidence.confidence && (
              <span>
                <span className="muted">Confidence stated in source </span>
                {evidence.confidence}
              </span>
            )}
          </span>
        </span>
      )}
    </span>
  );
}
