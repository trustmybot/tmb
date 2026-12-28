// An issue's status as one hollow circle in GitHub's style: the shape says the status, and on an open issue the colour says the priority.
import { type Icon, IssueClosedIcon, IssueDraftIcon, IssueOpenedIcon, SkipIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { Row } from '../../api/index.ts';
import { Named } from './NamedIcon.tsx';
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

const GREY = 'text-(--tmb-priority-low)';
const PRIORITY_COLOUR: Readonly<Record<(typeof PRIORITIES)[number], string>> = {
  urgent: 'text-(--tmb-priority-urgent)',
  high: 'text-(--tmb-priority-high)',
  medium: 'text-(--tmb-priority-medium)',
  low: GREY,
};
const NO_PRIORITY_COLOUR = 'text-fg';
const DONE_COLOUR = 'text-(--tmb-issue-done)';

const GREY_STATUSES: ReadonlySet<string> = new Set(['draft', 'not_planned', 'duplicate']);

/** Whether the circle says the issue's priority: only on an open issue that is no draft. */
const saysPriority = (issue: Row) => issue['state'] === 'open' && shownStatus(issue) !== 'done' && !GREY_STATUSES.has(shownStatus(issue));

function colourOf(issue: Row): string {
  if (GREY_STATUSES.has(shownStatus(issue))) return GREY;
  if (!saysPriority(issue)) return DONE_COLOUR;
  const priority = PRIORITIES.find((known) => known === issue['priority']);
  return priority ? PRIORITY_COLOUR[priority] : NO_PRIORITY_COLOUR;
}

const nameOf = (issue: Row) => `${words(shownStatus(issue))}${saysPriority(issue) ? `, ${issue['priority'] || 'no'} priority` : ''}`;

export const IssueStatusCircle = ({ issue }: { issue: Row }) => (
  <Named name={nameOf(issue)} className={colourOf(issue)} data-issue-status={shownStatus(issue)}>
    {shapeOf(issue)}
  </Named>
);
