import type { ReactNode } from 'react';
import type { Reliability } from '../api.ts';

export type BadgeTone = 'neutral' | 'accent' | 'attention' | 'danger' | 'quiet';

export function Badge({
  tone = 'neutral',
  children,
  title,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className={`badge badge--${tone}`} title={title}>
      {children}
    </span>
  );
}

/**
 * The reliability badge is the whole thesis of the talent review in one chip:
 * evidence that is uneven must *look* uneven. Independent, corroborated evidence
 * carries the accent; candidate-supplied evidence is flagged amber (not red —
 * it isn't broken, it's just weaker); unknown provenance reads as a gap.
 */
const RELIABILITY: Record<Reliability, { label: string; tone: BadgeTone; title: string }> = {
  independent: {
    label: 'Independent',
    tone: 'accent',
    title: 'Sourced by the fund, independent of the subject.',
  },
  observed: {
    label: 'Observed',
    tone: 'neutral',
    title: 'First-hand observation — board or operating record.',
  },
  self_supplied: {
    label: 'Self-supplied',
    tone: 'attention',
    title: 'Introduced by the subject. Not independently corroborated.',
  },
  unknown: {
    label: 'Provenance unknown',
    tone: 'quiet',
    title: 'The source of this evidence is not established in the corpus.',
  },
};

export function ReliabilityBadge({ value }: { value: Reliability | null }) {
  const meta = RELIABILITY[value ?? 'unknown'];
  return (
    <Badge tone={meta.tone} title={meta.title}>
      {meta.label}
    </Badge>
  );
}
