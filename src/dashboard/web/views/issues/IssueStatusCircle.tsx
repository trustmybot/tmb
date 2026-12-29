// An issue's status as one hollow circle in GitHub's style: the shape says the status and the colour the priority.
import { type Icon, IssueClosedIcon, IssueDraftIcon, IssueOpenedIcon, SkipIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { Row } from '../../api/index.ts';
import { Named } from '../../shared/index.ts';
import { PRIORITIES, shownStatus, STARTED_CATEGORY, words } from './issueWords.ts';

const PRIMER_RING = 'M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Z';

const primer = (PrimerIcon: Icon) => <PrimerIcon size={16} aria-hidden="true" />;

/** Primer's ring with an arc inside in the same line, for a status Primer draws no icon for. */
const ringWith = (arc: string) => (
  <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" focusable="false">
    <path fill="currentColor" d={PRIMER_RING} />
    <path fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" d={arc} />
  </svg>
);

const OPENED = primer(IssueOpenedIcon);
const CLOSED = primer(IssueClosedIcon);
const SKIPPED = primer(SkipIcon);
const IN_PROGRESS = ringWith('M8 4a4 4 0 0 1 0 8');

const SHAPES: Readonly<Record<string, ReactNode>> = {
  draft: primer(IssueDraftIcon),
  backlog: OPENED,
  todo: ringWith('M8 4a4 4 0 0 1 4 4'),
  in_progress: IN_PROGRESS,
  in_review: ringWith('M8 4a4 4 0 1 1-4 4'),
  done: CLOSED,
  not_planned: SKIPPED,
  duplicate: SKIPPED,
};

function shapeOf(issue: Row): ReactNode {
  const known = SHAPES[shownStatus(issue)];
  if (known) return known;
  if (issue['state'] !== 'open') return CLOSED;
  return issue['status_category'] === STARTED_CATEGORY ? IN_PROGRESS : OPENED;
}

const PRIORITY_COLOUR: Readonly<Record<(typeof PRIORITIES)[number], string>> = {
  urgent: 'text-(--tmb-priority-urgent)',
  high: 'text-(--tmb-priority-high)',
  medium: 'text-(--tmb-priority-medium)',
  low: 'text-(--tmb-priority-low)',
};
const NO_PRIORITY_COLOUR = 'text-(--tmb-priority-none)';

function colourOf(priority: unknown): string {
  const known = PRIORITIES.find((name) => name === priority);
  return known ? PRIORITY_COLOUR[known] : NO_PRIORITY_COLOUR;
}

const nameOf = (issue: Row) => `${words(shownStatus(issue))}, ${issue['priority'] || 'no'} priority`;

export const IssueStatusCircle = ({ issue }: { issue: Row }) => (
  <Named name={nameOf(issue)} className={colourOf(issue['priority'])} data-issue-status={shownStatus(issue)}>
    {shapeOf(issue)}
  </Named>
);

/** The circle's shape for an issue's status alone, in the text's colour. */
export const StatusShape = ({ issue }: { issue: Row }) => <span className="inline-flex text-fg">{shapeOf(issue)}</span>;

/** The shape of an issue with no status, in the colour of a priority, or of none. */
export const PriorityCircle = ({ priority = null }: { priority?: string | null }) => <span className={`inline-flex ${colourOf(priority)}`}>{OPENED}</span>;

/** The circle a row draws for an issue's status, in the colour of `priority`. */
export const StatusInPriority = ({ issue, priority }: { issue: Row; priority: string }) => <span className={`inline-flex ${colourOf(priority)}`}>{shapeOf(issue)}</span>;

/** The dot in Primer's opened circle. */
const STATUS_DOT = 'M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z';

interface RingProps {
  size?: number;
  className?: string;
}

/** Primer's ring in four equal arcs, one in each priority's colour. */
export const PriorityIcon = ({ size = 16, className = '', children }: RingProps & { children?: ReactNode }) => (
  <svg viewBox="0 0 16 16" width={size} height={size} fill="none" strokeWidth={1.5} aria-hidden="true" focusable="false" className={className}>
    <path stroke="var(--tmb-priority-urgent)" d="M8 .75A7.25 7.25 0 0 1 15.25 8" />
    <path stroke="var(--tmb-priority-high)" d="M15.25 8A7.25 7.25 0 0 1 8 15.25" />
    <path stroke="var(--tmb-priority-medium)" d="M8 15.25A7.25 7.25 0 0 1 .75 8" />
    <path stroke="var(--tmb-priority-low)" d="M.75 8A7.25 7.25 0 0 1 8 .75" />
    {children}
  </svg>
);

/** The four priorities' ring with the opened circle's dot in it, for status and priority together. */
export const StatusAndPriorityIcon = (props: RingProps) => (
  <PriorityIcon {...props}>
    <path fill="currentColor" d={STATUS_DOT} />
  </PriorityIcon>
);
