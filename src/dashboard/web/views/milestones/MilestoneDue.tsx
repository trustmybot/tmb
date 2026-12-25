import { AlertIcon, CalendarIcon } from '@primer/octicons-react';
import type { Milestone } from '../../api/index.ts';
import { dayWords, localToday } from '../../ui/index.ts';

/** Whether an open milestone's day has gone by; it is not past due on the day itself. */
export const isPastDue = ({ state, due_on }: Pick<Milestone, 'state' | 'due_on'>, today: string) => state === 'open' && due_on !== null && due_on < today;

export function MilestoneDue({ milestone }: { milestone: Milestone }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg-muted">
      <span className="inline-flex items-center gap-1.5">
        <CalendarIcon size={16} aria-hidden="true" />
        {milestone.due_on === null ? 'No due date' : `Due ${dayWords(milestone.due_on)}`}
      </span>
      {isPastDue(milestone, localToday()) && (
        <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
          <AlertIcon size={16} aria-hidden="true" />
          Past due
        </span>
      )}
    </p>
  );
}
