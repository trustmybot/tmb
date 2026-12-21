// Forked from Primer React StateLabel (github.com/primer/react, MIT), rebuilt as a tmb chip tinted by its state's tone without @primer/react.
import { IssueClosedIcon, IssueDraftIcon, IssueOpenedIcon, SkipIcon, type Icon } from '@primer/octicons-react';
import type { ReactNode } from 'react';

export type StateLabelStatus = 'open' | 'closed' | 'notPlanned' | 'draft';

const STATE: Record<StateLabelStatus, { icon: Icon; text: string; tone: string }> = {
  open: { icon: IssueOpenedIcon, text: 'Open', tone: 'tmb-tone-ok' },
  closed: { icon: IssueClosedIcon, text: 'Closed', tone: 'tmb-tone-accent' },
  notPlanned: { icon: SkipIcon, text: 'Not Planned', tone: 'tmb-tone-neutral' },
  draft: { icon: IssueDraftIcon, text: 'Draft', tone: 'tmb-tone-neutral' },
};

const SIZE = { small: 'h-6 gap-1 px-2 text-xs', medium: 'h-8 gap-1 px-3 text-sm' } as const;

export function StateLabel({ status, size = 'medium', children }: { status: StateLabelStatus; size?: keyof typeof SIZE; children?: ReactNode }) {
  const { icon: StateIcon, text, tone } = STATE[status];
  return (
    <span className={`tmb-tinted inline-flex items-center whitespace-nowrap rounded-inner font-medium text-fg ${SIZE[size]} ${tone}`}>
      <StateIcon size={16} aria-hidden="true" className="text-(--tone-text)" />
      {children ?? text}
    </span>
  );
}
