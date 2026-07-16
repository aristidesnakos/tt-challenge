import type { DocStatus } from '../api.ts';

const LABEL: Record<DocStatus, string> = {
  queued: 'Queued',
  processing: 'Processing',
  ready: 'Ready',
  failed: 'Failed',
};

/**
 * Status is always visible (DESIGN.md principle 2). The dot carries the state;
 * only `failed` gets signal colour, and `processing` gets the single piece of
 * motion in the product — because it is the one thing that is genuinely moving.
 */
export function StatusPill({ status }: { status: DocStatus }) {
  return (
    <span className={`status status--${status}`}>
      <span className="status__dot" aria-hidden="true" />
      {LABEL[status]}
    </span>
  );
}
