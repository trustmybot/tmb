// The mark a list's row draws for a status: a hollow circle, whose shape says the status, or the status's own icon where it has no circle.
import { CheckCircleIcon, SkipIcon, XCircleIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import { statusLook, toneClass } from './status.ts';

const PRIMER_RING = 'M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z';

/** Primer's ring with a line inside of the same width, for a status Primer draws no icon for. */
const ringWith = (line: string) => (
  <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" focusable="false">
    <path fill="currentColor" d={PRIMER_RING} />
    <path fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" d={line} />
  </svg>
);

/** How far work has come, as an arc that grows to a whole circle. */
export const PROGRESS_RINGS = {
  todo: ringWith('M8 4a4 4 0 0 1 4 4'),
  in_progress: ringWith('M8 4a4 4 0 0 1 0 8'),
  in_review: ringWith('M8 4a4 4 0 1 1-4 4'),
  approved: ringWith('M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z'),
} as const;

const CIRCLES: Readonly<Record<string, ReactNode>> = {
  in_progress: PROGRESS_RINGS.in_progress,
  in_review: PROGRESS_RINGS.in_review,
  approved: PROGRESS_RINGS.approved,
  done: <CheckCircleIcon size={16} aria-hidden="true" />,
  failed: <XCircleIcon size={16} aria-hidden="true" />,
  abandoned: <SkipIcon size={16} aria-hidden="true" />,
  stopped: ringWith('M6 6h4v4H6Z'),
};

/** A status's mark in its colour; what stands beside it, or names it, says its word. */
export function StatusCircle({ status }: { status: unknown }) {
  const { tone, icon: StatusIcon } = statusLook(status);
  return <span className={`inline-flex shrink-0 ${toneClass(tone)} text-(--tone-text)`}>{CIRCLES[String(status)] ?? <StatusIcon size={16} aria-hidden="true" />}</span>;
}
